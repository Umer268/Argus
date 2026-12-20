export interface AuthSession {
  id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface RefreshToken {
  id: string;
  session_id: string;
  token_hash: string;
  created_at: Date;
  consumed_at: Date | null;
}
