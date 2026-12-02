"""Registration, login (JWT issuance) and the current-user endpoint."""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from ..core.security import (
    DUMMY_PASSWORD_HASH,
    create_access_token,
    hash_password,
    verify_and_update_password,
    verify_password,
)
from ..dependencies import CurrentUser, DbSession
from ..models import User
from ..schemas.auth import RegisterRequest, RegisterResponse, Token, UserOut

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])

INCORRECT_CREDENTIALS_DETAIL = "Incorrect email or password"
DUPLICATE_EMAIL_DETAIL = "An account with this email already exists."

# RFC 6749 §5.1
TOKEN_RESPONSE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


@router.post("/register", response_model=RegisterResponse, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterRequest, db: DbSession, response: Response) -> RegisterResponse:
    """Create an account. Passwords are stored only as Argon2 hashes."""
    if db.scalar(select(User.id).where(User.email == payload.email)) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_EMAIL_DETAIL)

    user = User(email=payload.email, hashed_password=hash_password(payload.password))
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        # Two sign-ups with the same email at the same moment.
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_EMAIL_DETAIL)
    db.refresh(user)
    response.headers.update(TOKEN_RESPONSE_HEADERS)
    return RegisterResponse(
        id=user.id,
        email=user.email,
        access_token=create_access_token(subject=str(user.id)),
        token_type="bearer",
    )


@router.post("/token", response_model=Token)
def login_for_access_token(
    form_data: Annotated[OAuth2PasswordRequestForm, Depends()],
    db: DbSession,
    response: Response,
) -> Token:
    """Verify email/password and return a signed JWT.

    The OAuth2 form's "username" field holds the email. A wrong email and a
    wrong password return the same 401, and an unknown email still runs a
    hash check so response time does not reveal registered emails.
    """
    email = form_data.username.strip().lower()
    user = db.scalar(select(User).where(User.email == email))

    if user is not None:
        password_ok, new_hash = verify_and_update_password(form_data.password, user.hashed_password)
        if password_ok and new_hash is not None:
            # Move older hashes to the current, faster settings. If saving fails, the
            # login still succeeds and the upgrade is tried again next time.
            user.hashed_password = new_hash
            try:
                db.commit()
            except SQLAlchemyError:
                db.rollback()
                logger.warning("Could not save an upgraded password hash for user %s", user.id)
    else:
        verify_password(form_data.password, DUMMY_PASSWORD_HASH)
        password_ok = False

    if user is None or not password_ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=INCORRECT_CREDENTIALS_DETAIL,
            headers={"WWW-Authenticate": "Bearer"},
        )

    response.headers.update(TOKEN_RESPONSE_HEADERS)
    return Token(access_token=create_access_token(subject=str(user.id)), token_type="bearer")


@router.get("/me", response_model=UserOut)
def read_me(current_user: CurrentUser) -> User:
    return current_user
