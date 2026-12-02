from types import SimpleNamespace
from typing import Any

import pytest
from google.genai import errors
from httpx import ReadTimeout

from backend.app.services.question_generator import (
    GeminiQuestionGenerator,
    InterviewContext,
    QuestionBank,
    ResilientQuestionGenerator,
    Turn,
)

CONTEXT = InterviewContext(
    target_role="Data Analyst",
    experience_level="junior",
    job_description="SQL dashboards for the finance team.",
)


class StubGenerator:
    def __init__(self, result: Any):
        self.result = result
        self.calls = []

    def next_question(self, context, history) -> str:
        self.calls.append((context, list(history)))
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def test_bank_never_repeats_a_question_already_asked():
    bank = QuestionBank()
    history: list[Turn] = []
    for _ in range(5):
        question = bank.next_question(CONTEXT, history)
        history.append(Turn(question=question, answer="An answer."))
    assert len({turn.question for turn in history}) == 5


def test_resilient_generator_uses_the_primary_question():
    primary = StubGenerator("Tell me about a dashboard that changed a decision.")
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    assert generator.next_question(CONTEXT, []) == "Tell me about a dashboard that changed a decision."


def test_resilient_generator_falls_back_when_primary_fails():
    generator = ResilientQuestionGenerator(StubGenerator(RuntimeError("Gemini down")), QuestionBank())
    question = generator.next_question(CONTEXT, [])
    assert question in QuestionBank.QUESTIONS


@pytest.mark.parametrize("bad", ["", "   ", "Tell me about yourself."])
def test_resilient_generator_falls_back_on_blank_or_repeated_question(bad):
    history = [Turn(question="Tell me about yourself.", answer="I like data.")]
    generator = ResilientQuestionGenerator(StubGenerator(bad), QuestionBank())
    question = generator.next_question(CONTEXT, history)
    assert question.strip()
    assert question != "Tell me about yourself."


class FakeGeminiModels:
    def __init__(self, question):
        self.question = question
        self.requests = []

    def generate_content(self, *, model, contents, config):
        self.requests.append({"model": model, "contents": contents, "config": config})
        return SimpleNamespace(parsed=SimpleNamespace(question=self.question), text=None)


@pytest.mark.parametrize(
    "failure",
    [
        errors.ServerError(503, {"error": {"message": "Overloaded"}}),
        errors.ServerError(502, {"error": {"message": "Bad gateway"}}),
        errors.ClientError(429, {"error": {"message": "Quota exceeded"}}),
        ReadTimeout("Timed out"),
    ],
)
@pytest.mark.parametrize("follow_up", [False, True])
def test_interview_generation_uses_fallback_models_in_order(failure, follow_up, monkeypatch):
    from backend.app.services import question_generator

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(
        gemini_api_key="", gemini_fallback_models=("backup", "last"),
    ))

    class Models:
        calls = []

        def generate_content(self, *, model, contents, config):
            self.calls.append(model)
            assert 0 < config.http_options.timeout <= 8_000
            if model != "last":
                raise failure
            parsed = SimpleNamespace(question="What changed?", action="follow_up", follow_up="What changed?")
            return SimpleNamespace(parsed=parsed, text=None)

    models = Models()
    # A retryable error must advance even if the hedge timer cannot fire.
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="primary", hedge_after=60)
    if follow_up:
        step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
        assert step.follow_up == "What changed?"
    else:
        assert generator.next_question(CONTEXT, []) == "What changed?"
    assert models.calls == ["primary", "backup", "last"]


def test_gemini_validation_error_does_not_try_fallback_models(caplog, monkeypatch):
    from backend.app.services import question_generator

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(
        gemini_api_key="", gemini_fallback_models=("backup",),
    ))

    class Models:
        calls = []

        def generate_content(self, *, model, contents, config):
            self.calls.append(model)
            raise errors.ClientError(400, {"error": {"message": "Invalid request"}})

    models = Models()
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="primary")
    resilient = ResilientQuestionGenerator(generator, QuestionBank())
    assert resilient.next_question(CONTEXT, []) in QuestionBank.QUESTIONS
    assert models.calls == ["primary"]
    assert "400" in caplog.text


def test_gemini_generator_sends_settings_and_previous_answers_to_the_model():
    models = FakeGeminiModels("  What did the finance team do with that dashboard?  ")
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="test-model")
    history = [Turn(question="Describe a hard query.", answer="I rewrote a 40-table join.")]

    question = generator.next_question(CONTEXT, history)

    assert question == "What did the finance team do with that dashboard?"
    prompt = models.requests[0]["contents"]
    for expected in ["Data Analyst", "junior", "SQL dashboards", "Describe a hard query.", "40-table join"]:
        assert expected in prompt
    assert models.requests[0]["model"] == "test-model"


# --- Follow-ups -------------------------------------------------------------

from backend.app.services.question_generator import NextStep  # noqa: E402

ANSWERED = [Turn(question="Describe a hard query.", answer="We fixed it.")]


class StubStepGenerator(StubGenerator):
    def __init__(self, step: Any, question: Any = "Tell me about a launch you led."):
        super().__init__(question)
        self.step = step
        self.step_calls = []

    def next_step(self, context, history, *, can_follow_up, is_last):
        self.step_calls.append({"can_follow_up": can_follow_up, "is_last": is_last})
        if isinstance(self.step, Exception):
            raise self.step
        return self.step


def test_resilient_generator_keeps_a_good_follow_up():
    primary = StubStepGenerator(NextStep(follow_up="  What did you change yourself?  "))
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
    assert step == NextStep(follow_up="What did you change yourself?")


def test_resilient_generator_tries_a_new_question_after_a_failed_follow_up_decision():
    primary = StubStepGenerator(RuntimeError("Could not decide"))
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
    assert step == NextStep(next_question="Tell me about a launch you led.")


def test_resilient_generator_ignores_a_follow_up_that_is_not_allowed():
    primary = StubStepGenerator(NextStep(follow_up="A third probe?"))
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=False, is_last=True)
    assert step == NextStep()


@pytest.mark.parametrize("bad", [NextStep(), NextStep(next_question="Describe a hard query.")])
def test_resilient_generator_replaces_a_missing_or_repeated_next_question(bad):
    generator = ResilientQuestionGenerator(StubStepGenerator(bad), QuestionBank())
    step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
    assert step.next_question in QuestionBank.QUESTIONS


class FakeStepModels:
    def __init__(self, parsed):
        self.parsed = parsed
        self.requests = []

    def generate_content(self, *, model, contents, config):
        self.requests.append(contents)
        return SimpleNamespace(parsed=self.parsed, text=None)


def test_gemini_generator_can_ask_a_follow_up():
    models = FakeStepModels(SimpleNamespace(action="follow_up", follow_up=" Got it. What was the result? ", next_question=""))
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="test-model")

    step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)

    assert step == NextStep(follow_up="Got it. What was the result?")
    assert '"follow_ups_left_for_this_question": true' in models.requests[0]


def test_gemini_generator_moves_on_with_the_next_question():
    models = FakeStepModels(SimpleNamespace(action="move_on", follow_up="", next_question="Tell me about a conflict."))
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="test-model")
    step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
    assert step == NextStep(next_question="Tell me about a conflict.")


def test_gemini_generator_skips_the_call_when_the_interview_is_over():
    models = FakeStepModels(None)
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="test-model")
    assert generator.next_step(CONTEXT, ANSWERED, can_follow_up=False, is_last=True) == NextStep()
    assert models.requests == []


# --- Hedging stalled calls --------------------------------------------------

import threading  # noqa: E402
import time  # noqa: E402
from concurrent.futures import ThreadPoolExecutor  # noqa: E402


class StallOnceModels:
    """The primary hangs (like a stalled Gemini request); the backup answers at once."""

    def __init__(self):
        self.calls = []
        self.release = threading.Event()

    def generate_content(self, *, model, contents, config):
        self.calls.append(model)
        if model == "m":
            self.release.wait(5)
            return SimpleNamespace(parsed=SimpleNamespace(question="Too late."), text=None)
        return SimpleNamespace(parsed=SimpleNamespace(question="The hedged question?"), text=None)


def test_a_stalled_gemini_call_is_hedged_with_the_next_model(monkeypatch):
    from backend.app.services import question_generator

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(
        gemini_fallback_models=("m", "backup", "backup"),
    ))
    models = StallOnceModels()
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="m", hedge_after=0.05)
    started = time.perf_counter()

    try:
        question = generator.next_question(CONTEXT, [])
    finally:
        models.release.set()
    assert question == "The hedged question?"
    assert models.calls == ["m", "backup"]
    assert time.perf_counter() - started < 2


def test_a_fast_gemini_call_is_not_hedged():
    models = FakeGeminiModels("Quick question?")
    generator = GeminiQuestionGenerator(client=SimpleNamespace(models=models), model="m", hedge_after=1)
    assert generator.next_question(CONTEXT, []) == "Quick question?"
    assert len(models.requests) == 1


def test_saturated_question_pool_falls_back_and_recovers_after_http_timeouts(monkeypatch):
    from backend.app.services import question_generator

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(
        gemini_fallback_models=("backup",),
    ))
    monkeypatch.setattr(question_generator, "QUESTION_BUDGET_MS", 700)
    slots = threading.BoundedSemaphore(2)
    monkeypatch.setattr(question_generator, "_hedge_slots", slots, raising=False)
    started = threading.Barrier(3)
    timeouts = {}
    retry_options = {}

    class TimeoutModels:
        def generate_content(self, *, model, contents, config):
            options = config.http_options
            timeouts[model] = options.timeout
            retry_options[model] = options.retry_options
            started.wait(timeout=1)
            time.sleep(options.timeout / 1000)
            raise ReadTimeout("The fake HTTP request reached its timeout")

    slow = GeminiQuestionGenerator(client=SimpleNamespace(models=TimeoutModels()), model="primary", hedge_after=0.04)
    fast_models = FakeGeminiModels("The pool is available?")
    fast = GeminiQuestionGenerator(client=SimpleNamespace(models=fast_models), model="fast")
    slow_generator = ResilientQuestionGenerator(slow, QuestionBank())
    fast_generator = ResilientQuestionGenerator(fast, QuestionBank())
    with ThreadPoolExecutor(max_workers=2) as pool, ThreadPoolExecutor(max_workers=1) as callers:
        monkeypatch.setattr(question_generator, "_hedge_pool", pool)
        slow_turn = callers.submit(slow_generator.next_question, CONTEXT, [])
        started.wait(timeout=1)

        start = time.monotonic()
        assert fast_generator.next_question(CONTEXT, []) in QuestionBank.QUESTIONS
        assert time.monotonic() - start < 0.3
        assert fast_models.requests == []
        assert slow_turn.result(timeout=1) in QuestionBank.QUESTIONS
        assert 0 < timeouts["backup"] < timeouts["primary"] <= 700
        assert all(options.attempts == 1 for options in retry_options.values())

        # A caller may get the bank just before the transport raises its timeout.
        assert slots.acquire(timeout=0.3)
        assert slots.acquire(timeout=0.3)
        slots.release()
        slots.release()
        start = time.monotonic()
        assert fast_generator.next_question(CONTEXT, []) == "The pool is available?"
        assert time.monotonic() - start < 0.3


@pytest.mark.parametrize("follow_up", [False, True])
def test_interview_generation_shares_one_deadline_across_fallback_models(monkeypatch, follow_up):
    from backend.app.services import question_generator

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(
        gemini_api_key="", gemini_fallback_models=("backup", "last"),
    ))
    monkeypatch.setattr(question_generator, "QUESTION_BUDGET_MS", 300)
    release = threading.Event()
    calls = []

    class Models:
        def generate_content(self, *, model, contents, config):
            calls.append((model, config.http_options.timeout))
            if model == "primary":
                time.sleep(0.04)
                raise errors.ServerError(503, {"error": {"message": "Overloaded"}})
            release.wait(3)
            parsed = SimpleNamespace(question="Too late?", action="follow_up", follow_up="Too late?")
            return SimpleNamespace(parsed=parsed, text=None)

    primary = GeminiQuestionGenerator(client=SimpleNamespace(models=Models()), model="primary", hedge_after=0.15)
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    started = time.monotonic()
    try:
        if follow_up:
            step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
            assert step.follow_up is None
            assert step.next_question in QuestionBank.QUESTIONS
        else:
            assert generator.next_question(CONTEXT, []) in QuestionBank.QUESTIONS
        assert time.monotonic() - started < 1.0
        assert [model for model, _ in calls] == ["primary", "backup", "last"]
        primary_timeout, backup_timeout, hedge_timeout = [timeout for _, timeout in calls]
        assert 0 < hedge_timeout < backup_timeout < primary_timeout <= 300
    finally:
        release.set()


def test_failed_step_and_move_on_question_share_one_budget(monkeypatch):
    from backend.app.services import question_generator

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(gemini_fallback_models=()))
    monkeypatch.setattr(question_generator, "QUESTION_BUDGET_MS", 400)
    release = threading.Event()
    timeouts = []

    class Models:
        def generate_content(self, *, model, contents, config):
            timeouts.append(config.http_options.timeout)
            if contents.startswith("Decide"):
                time.sleep(0.2)
                raise errors.ServerError(503, {"error": {"message": "Overloaded"}})
            release.wait(3)
            return SimpleNamespace(parsed=SimpleNamespace(question="Too late?"), text=None)

    primary = GeminiQuestionGenerator(client=SimpleNamespace(models=Models()), model="primary")
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    started = time.monotonic()
    try:
        step = generator.next_step(CONTEXT, ANSWERED, can_follow_up=True, is_last=False)
        assert step.follow_up is None
        assert step.next_question in QuestionBank.QUESTIONS
        assert len(timeouts) == 2
        step_timeout, question_timeout = timeouts
        assert 0 < question_timeout <= step_timeout - 180
        assert time.monotonic() - started < 0.55
    finally:
        release.set()


def test_start_interview_persists_a_bank_question_within_the_first_question_budget(monkeypatch, session_factory):
    from backend.app.models import User
    from backend.app.services import question_generator
    from backend.app.services.interview_service import start_interview

    monkeypatch.setattr(question_generator, "get_settings", lambda: SimpleNamespace(gemini_fallback_models=()))
    timeouts = []

    class TimeoutModels:
        def generate_content(self, *, model, contents, config):
            timeout_ms = config.http_options.timeout
            timeouts.append(timeout_ms)
            assert 0 < timeout_ms <= 8_000
            time.sleep(timeout_ms / 1000)
            raise ReadTimeout("The fake HTTP request reached its timeout")

    primary = GeminiQuestionGenerator(client=SimpleNamespace(models=TimeoutModels()), model="primary")
    generator = ResilientQuestionGenerator(primary, QuestionBank())
    with session_factory() as db:
        user = User(email="candidate@example.com", hashed_password="unused")
        db.add(user)
        db.commit()

        start = time.monotonic()
        interview = start_interview(db, user_id=user.id, context=CONTEXT, generator=generator)
        assert time.monotonic() - start < 8.5
        assert len(timeouts) == 1
        assert len(interview.questions) == 1
        assert interview.questions[0].question_text in QuestionBank.QUESTIONS
