export class AccountAlreadyExistsError extends Error {
  constructor() {
    super("An account with this email already exists.");
    this.name = "AccountAlreadyExistsError";
  }
}

export class GoogleAccountConflictError extends AccountAlreadyExistsError {
  constructor() {
    super();
    this.name = "GoogleAccountConflictError";
  }
}

export class InvalidCredentialsError extends Error {
  constructor() {
    super("Invalid email or password.");
    this.name = "InvalidCredentialsError";
  }
}

export class InvalidRefreshTokenError extends Error {
  constructor() {
    super("Invalid refresh token.");
    this.name = "InvalidRefreshTokenError";
  }
}
