import { useNavigate } from "react-router";
import { useAuth } from "./AuthProvider";

export function useSignOut() {
  const { logout } = useAuth();
  const navigate = useNavigate();

  return () => {
    navigate("/signin", { replace: true });
    void logout();
  };
}
