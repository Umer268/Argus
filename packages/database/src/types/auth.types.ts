export interface User {
  id: string;
  name: string;
  email: string;
  avatar_url: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface UserCredentials {
  id: string;
  email: string;
  password_hash: string | null;
}

export interface CreateUserInput {
  name: string;
  email: string;
  password_hash?: string | null;
  avatar_url?: string | null;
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
