// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import TokenGate from './components/TokenGate';
import Layout from './components/Layout';
import FeedPage from './pages/FeedPage';
import PostDetailPage from './pages/PostDetailPage';
import QuarantinePage from './pages/QuarantinePage';
import OutboundPage from './pages/OutboundPage';
import SystemPage from './pages/SystemPage';
import AuditPage from './pages/AuditPage';
import SourcesPage from './pages/SourcesPage';
import MobileBridgePage from './pages/MobileBridgePage';
import SettingsPage from './pages/SettingsPage';
import FiltersPage from './pages/FiltersPage';
import OnboardingPage from './pages/onboarding/OnboardingPage';
import { useSetupStatus } from './hooks/useSetupStatus';
import { RestartPendingProvider } from './components/RestartPendingContext';
import RestartBanner from './components/RestartBanner';

export default function App() {
  return (
    <TokenGate>
      <BrowserRouter>
        <RestartPendingProvider>
          <RestartBanner />
          <AppRoutes />
        </RestartPendingProvider>
      </BrowserRouter>
    </TokenGate>
  );
}

// Shell 17 M7: when operator.yaml has no onboarding.completed_at, the wizard
// is the only reachable page. Direct navigation to /onboarding is always
// allowed so the redirect can't trap the user in a loop.
function AppRoutes() {
  const { status } = useSetupStatus();
  const location = useLocation();

  if (status?.needsOnboarding && location.pathname !== '/onboarding') {
    return <Navigate to="/onboarding" replace />;
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Navigate to="/feed" replace />} />
        <Route path="/feed" element={<FeedPage />} />
        <Route path="/feed/:id" element={<PostDetailPage />} />
        <Route path="/quarantine" element={<QuarantinePage />} />
        <Route path="/outbound" element={<OutboundPage />} />
        <Route path="/mobile" element={<MobileBridgePage />} />
        <Route path="/system" element={<SystemPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/filters" element={<FiltersPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/sources" element={<SourcesPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />
      </Routes>
    </Layout>
  );
}
