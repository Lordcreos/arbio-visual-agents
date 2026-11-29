import { Route, Routes } from 'react-router';
import type { Role } from '@arbio/contracts';
import {
  RedirectIfAuthenticated,
  RequireRole,
} from '../auth/RouteGuards';
import { AppShell } from '../components/AppShell';
import { AuditBoardPage } from '../pages/AuditBoardPage';
import { AuditCasePage } from '../pages/AuditCasePage';
import { GuestCasePage } from '../pages/GuestCasePage';
import { GuestHomePage } from '../pages/GuestHomePage';
import { LandingPage } from '../pages/LandingPage';
import { LoginPage } from '../pages/LoginPage';
import { NotFoundPage } from '../pages/NotFoundPage';

const GUEST_ROLES: readonly Role[] = ['guest'];
const AUDIT_ROLES: readonly Role[] = ['auditor', 'admin'];

export function AppRouter() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />

      <Route element={<RedirectIfAuthenticated />}>
        <Route path="/login" element={<LoginPage />} />
      </Route>

      <Route element={<RequireRole allowedRoles={GUEST_ROLES} />}>
        <Route element={<AppShell />}>
          <Route path="/guest" element={<GuestHomePage />} />
          <Route path="/guest/case/:id" element={<GuestCasePage />} />
        </Route>
      </Route>

      <Route element={<RequireRole allowedRoles={AUDIT_ROLES} />}>
        <Route element={<AppShell />}>
          <Route path="/audit" element={<AuditBoardPage />} />
          <Route path="/audit/case/:id" element={<AuditCasePage />} />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
