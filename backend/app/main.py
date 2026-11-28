from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import get_settings
from .routers.auth import router as auth_router
from .routers.feedback import router as feedback_router
from .routers.interviews import router as interviews_router, submit_answer
from .routers.recordings import router as recordings_router
from .routers.resume import router as resume_router
from .routers.voice import router as voice_router

app = FastAPI(
    title="Mockwright API",
    description="Voice-first behavioral interview practice.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
async def redact_answer_validation_input(request: Request, exc: RequestValidationError) -> JSONResponse:
    if request.scope.get("endpoint") is submit_answer:
        # Validation errors can include the entire delivery object as input.
        exc = RequestValidationError([
            {key: value for key, value in error.items() if key != "input"}
            for error in exc.errors()
        ])
    return await request_validation_exception_handler(request, exc)


app.include_router(auth_router)
app.include_router(interviews_router)
app.include_router(feedback_router)
app.include_router(recordings_router)
app.include_router(resume_router)
app.include_router(voice_router)


@app.get("/health", tags=["health"])
def health_status():
    return {"status": "ok"}
