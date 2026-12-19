export class AccountAlreadyExistsError extends Error {
  constructor() {
    super("An account with this email already exists.");
    this.name = "AccountAlreadyExistsError";
  }
}

export class InvalidCredentialsError extends Error {
  constructor() {
    super("Invalid email or password.");
    this.name = "InvalidCredentialsError";
  }
}
