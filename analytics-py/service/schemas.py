from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_CLAIMS = 10_000
Money = Decimal


class MotorRisk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    vehicleAgeYears: int = Field(ge=0, le=30)
    annualKm: int = Field(ge=0, le=200_000)


class HomeRisk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    construction: Literal["brick", "wood"]
    floodZone: bool


class HealthRisk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    smoker: bool


class TravelRisk(BaseModel):
    model_config = ConfigDict(extra="forbid")
    destinationRisk: Literal["low", "medium", "high"]


RISK = {"motor": MotorRisk, "home": HomeRisk, "health": HealthRisk, "travel": TravelRisk}


class QuoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line: Literal["motor", "home", "health", "travel"]
    rule_version: Literal["v1", "v2"]
    sum_insured: Money = Field(gt=0, max_digits=14, decimal_places=2)
    term_months: Literal[6, 12]
    age: int = Field(ge=0, le=120)
    risk: dict
    claims_history: int = Field(default=0, ge=0, le=100)

    @model_validator(mode="after")
    def _risk_matches_line(self) -> QuoteRequest:
        self.risk = RISK[self.line].model_validate(self.risk).model_dump()
        return self


class QuoteResponse(BaseModel):
    premium: str
    rule_version: str
    decision: Literal["quoted", "referred", "declined"]
    reasons: list[str]
    breakdown: dict[str, str]


class Coverage(BaseModel):
    code: str
    limit: Money
    deductible: Money
    exclusions: list[str] = []


class EligibilityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    policyStatus: Literal["active", "cancelled", "expired"]
    effectiveFrom: date
    effectiveTo: date
    incidentDate: date
    reportedDate: date
    cause: str = Field(pattern=r"^[a-z_]{2,40}$")
    amountClaimed: Money = Field(gt=0)
    coverage: Coverage | None


class ClaimIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    claim_id: str = Field(min_length=1, max_length=64)
    policy_id: str = Field(min_length=1, max_length=64)
    line: str = Field(max_length=20)
    coverage: str = Field(max_length=20)
    status: Literal["submitted", "incomplete", "under_review", "approved", "rejected", "appealed", "settled", "withdrawn"]
    amount_claimed: Money = Field(gt=0)
    approved_amount: Money | None = None
    incident_date: date
    policy_start: date
    created_at: datetime
    decided_at: datetime | None = None
    settled_at: datetime | None = None

    @model_validator(mode="after")
    def _consistent(self) -> ClaimIn:
        if self.decided_at and self.decided_at < self.created_at:
            raise ValueError("decided_at is before created_at")
        if self.settled_at and not self.decided_at:
            raise ValueError("settled_at requires decided_at")
        return self


class ClaimsAnalyticsRequest(BaseModel):
    """The Express API sends ONE organization's claims, pseudonymous ids only. This service stores nothing."""
    model_config = ConfigDict(extra="forbid")
    claims: list[ClaimIn] = Field(max_length=MAX_CLAIMS)
