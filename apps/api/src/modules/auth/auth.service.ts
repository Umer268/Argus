import { randomBytes } from "node:crypto";
import {
  createUser,
  findUserById,
  findUserCredentialsByEmail,
  type User,
} from "@argus/database";
import { AccountAlreadyExistsError, InvalidCredentialsError } from "./auth.errors.js";
import { hashPassword, verifyPassword } from "./auth.password.js";
import type { LoginInput, SignupInput } from "./auth.schemas.js";
import { generateAccessToken } from "./auth.token.js";

// Prepare the dummy hash at startup so requests only perform verification.
const dummyPasswordHash = await hashPassword(randomBytes(32).toString("base64url"));

export async function signup(
  db: Parameters<typeof createUser>[0],
  input: SignupInput,
): Promise<User> {
  const passwordHash = await hashPassword(input.password);

  try {
    return await createUser(db, {
      name: input.name.trim(),
      email: input.email,
      password_hash: passwordHash,
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505" &&
      "constraint" in error &&
      error.constraint === "users_email_key"
    ) {
      throw new AccountAlreadyExistsError();
    }
    throw error;
  }
}

export async function login(
  db: Parameters<typeof findUserCredentialsByEmail>[0],
  input: LoginInput,
): Promise<{ accessToken: string; user: User }> {
  const credentials = await findUserCredentialsByEmail(db, input.email);
  const passwordHash = credentials?.password_hash ?? null;
  const passwordMatches = await verifyPassword(input.password, passwordHash ?? dummyPasswordHash);
  if (credentials === null || passwordHash === null || !passwordMatches) {
    throw new InvalidCredentialsError();
  }

  const user = await findUserById(db, credentials.id);
  if (user === null) {
    throw new InvalidCredentialsError();
  }

  const accessToken = await generateAccessToken(user.id);
  return { accessToken, user };
}

export async function getCurrentUser(
  db: Parameters<typeof findUserById>[0],
  userId: string,
): Promise<User> {
  const user = await findUserById(db, userId);
  if (user === null) {
    throw new InvalidCredentialsError();
  }
  return user;
}
