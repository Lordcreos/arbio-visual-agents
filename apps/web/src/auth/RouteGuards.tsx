import { Navigate, Outlet, useLocation } from 'react-router';
import { ROLE_HOME, type Role } from '@arbio/contracts';
import { AUTH_STATUS, useAuth } from './AuthProvider';
import { LoadingView } from '../components/LoadingView';

export interface RequireRoleProps {
  readonly allowedRoles: readonly Role[];
}

/**
 * UX-only route guard. Real authorization is enforced server-side and by Postgres RLS.
 */
export function RequireRole({ allowedRoles }: RequireRoleProps) {
  const { status, me } = useAuth();
  const location = useLocation();

  if (status === AUTH_STATUS.LOADING) {
    return <LoadingView />;
  }

  if (status !== AUTH_STATUS.AUTHENTICATED || !me) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (!allowedRoles.includes(me.role)) {
    return <Navigate to={ROLE_HOME[me.role]} replace />;
  }

  return <Outlet />;
}

export function RedirectIfAuthenticated() {
  const { status, me } = useAuth();

  if (status === AUTH_STATUS.LOADING) {
    return <LoadingView />;
  }

  if (status === AUTH_STATUS.AUTHENTICATED && me) {
    return <Navigate to={ROLE_HOME[me.role]} replace />;
  }

  return <Outlet />;
}

export function RoleHomeRedirect() {
  const { status, me } = useAuth();

  if (status === AUTH_STATUS.LOADING) {
    return <LoadingView />;
  }

  if (status === AUTH_STATUS.AUTHENTICATED && me) {
    return <Navigate to={ROLE_HOME[me.role]} replace />;
  }

  return <Navigate to="/login" replace />;
}
