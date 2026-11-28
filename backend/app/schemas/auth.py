"""Pydantic schemas for the auth endpoints."""

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return value.strip().lower()


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str


class Token(BaseModel):
    """Bearer credentials issued after login or registration."""

    access_token: str
    token_type: str


class RegisterResponse(UserOut, Token):
    """The new account and its login credentials."""
