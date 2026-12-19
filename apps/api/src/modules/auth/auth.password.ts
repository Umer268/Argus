import * as argon2 from "argon2";

export async function hashPassword(password: string): Promise<string> {
  try {
    return await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  } catch {
    throw new Error("Password hashing failed.");
  }
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  try {
    if (!passwordHash.startsWith("$argon2id$")) {
      return false;
    }
    return await argon2.verify(passwordHash, password);
  } catch {
    return false;
  }
}
