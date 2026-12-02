"""Shared Gemini client and model fallback policy."""
from __future__ import annotations

import logging
from collections.abc import Callable
from functools import lru_cache
from time import monotonic, sleep
from typing import TypeVar

from google import genai
from google.genai import errors, types
from httpx import TimeoutException
from httpx2 import TimeoutException as Httpx2Timeout

from ..config import get_settings

REQUEST_TIMEOUT_MS = 15_000
FEEDBACK_TIMEOUT_MS = 30_000
FEEDBACK_ATTEMPTS = 2
FEEDBACK_DEADLINE_SECONDS = 60
_TIMEOUT_ERRORS = (TimeoutError, TimeoutException, Httpx2Timeout)
_T = TypeVar("_T")
logger = logging.getLogger(__name__)


class GeminiRequestError(RuntimeError):
    """A safe-to-log summary of a failed Gemini request."""


class GeminiDeadlineError(GeminiRequestError):
    """The total request budget is exhausted."""


class GeminiResponseError(RuntimeError):
    """Gemini returned a response that failed application validation."""


class GeminiUnavailableError(RuntimeError):
    """GEMINI_API_KEY is not configured."""


@lru_cache
def get_gemini_client() -> genai.Client:
    api_key = get_settings().gemini_api_key
    if not api_key:
        raise GeminiUnavailableError("GEMINI_API_KEY is not set.")
    return genai.Client(
        api_key=api_key,
        # The application owns retries so attempts and fallback order are predictable.
        http_options=types.HttpOptions(
            timeout=REQUEST_TIMEOUT_MS, retry_options=types.HttpRetryOptions(attempts=1)
        ),
    )


def is_retryable(error: BaseException) -> bool:
    if isinstance(error, errors.APIError):
        return error.code == 429 or 500 <= error.code < 600
    return isinstance(error, _TIMEOUT_ERRORS)


def _failure_details(model: str, error: Exception, api_key: str) -> str:
    if api_key:
        model = model.replace(api_key, "[redacted]")
    if isinstance(error, errors.APIError):
        status = f"{error.code} {error.status or ''}".strip()
        message = str(error.message) if error.message is not None else type(error).__name__
    elif isinstance(error, _TIMEOUT_ERRORS):
        status = "timeout"
        message = str(error) or type(error).__name__
    else:
        return f"{model}: {type(error).__name__}"

    if api_key:
        status = status.replace(api_key, "[redacted]")
        message = message.replace(api_key, "[redacted]")
    return f"{model}: {status} {' '.join(message.split())[:300]}"


def _time_remaining(deadline: float) -> float:
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise GeminiDeadlineError("Gemini feedback deadline exceeded.")
    return remaining


def generate_feedback_with_fallback(primary_model: str, request: Callable[[str, int], _T]) -> _T:
    deadline = monotonic() + FEEDBACK_DEADLINE_SECONDS

    def bounded_request(model: str) -> _T:
        timeout_ms = min(FEEDBACK_TIMEOUT_MS, max(1, int(_time_remaining(deadline) * 1_000)))
        try:
            return request(model, timeout_ms)
        finally:
            _time_remaining(deadline)

    return generate_with_fallback(primary_model, bounded_request, attempts=FEEDBACK_ATTEMPTS, deadline=deadline)


def generate_with_fallback(
    primary_model: str, request: Callable[[str], _T], *, attempts: int = 1, deadline: float | None = None
) -> _T:
    settings = get_settings()
    models = tuple(dict.fromkeys((primary_model, *settings.gemini_fallback_models)))
    for model in models:
        for attempt in range(attempts):
            try:
                return request(model)
            except GeminiDeadlineError:
                raise
            except GeminiResponseError:
                if attempt + 1 == attempts:
                    raise
                continue
            except Exception as error:
                details = _failure_details(model, error, settings.gemini_api_key)
                logger.warning("Gemini request failed on %s", details)
                if not is_retryable(error) or (model == models[-1] and attempt == attempts - 1):
                    raise GeminiRequestError(details) from None
                if attempt + 1 < attempts:
                    delay = min(0.5 * 2**attempt, 4.0)
                    if deadline is not None:
                        delay = min(delay, _time_remaining(deadline))
                    sleep(delay)
    raise AssertionError("Gemini requests require at least one attempt per model.")
