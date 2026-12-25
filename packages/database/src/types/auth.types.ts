export interface User {
  id: string;
  name: string;
  email: string;
  email_verified_at: Date | null;
  avatar_url: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface UserCredentials {
  id: string;
  email: string;
  password_hash: string | null;
  email_verified_at: Date | null;
  auth_version: number;
}

export interface CreateUserInput {
  name: string;
  email: string;
  password_hash?: string | null;
  avatar_url?: string | null;
  email_verified_at?: Date | null;
}

export interface AuthIdentity {
  id: string;
  user_id: string;
  provider: string;
  provider_user_id: string;
  created_at: Date;
}

export interface CreateAuthIdentityInput {
  user_id: string;
  provider: string;
  provider_user_id: string;
}
