import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Layout from './components/Layout'
import ProtectedRoute from './components/ProtectedRoute'
import Dashboard from './pages/Dashboard'
import Endpoint from './pages/Endpoint'
import Providers from './pages/Providers'
import ProviderDetail from './pages/ProviderDetail'
import Settings from './pages/Settings'
import Models from './pages/Models'
import Usage from './pages/Usage'
import Quota from './pages/Quota'
import AuthFiles from './pages/AuthFiles'
import Logs from './pages/Logs'
import Playground from './pages/Playground'
import Combos from './pages/Combos'
import Proxies from './pages/Proxies'
import DevoraWorkspace from './pages/DevoraWorkspace'
import DevoraUsage from './pages/DevoraUsage'
import UnslothDetail from './pages/unsloth/UnslothDetail'
import Login from './pages/Login'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<ProtectedRoute />}>
          <Route element={<Layout />}>
            <Route path="/" element={<Navigate to="/admin" replace />} />
            <Route path="/admin" element={<Dashboard />} />
            <Route path="/admin/endpoint" element={<Endpoint />} />
            <Route path="/admin/providers" element={<Providers />} />
            <Route path="/admin/providers/uns" element={<UnslothDetail />} />
            <Route path="/admin/providers/:id" element={<ProviderDetail />} />
            <Route path="/admin/settings" element={<Settings />} />
            <Route path="/admin/models" element={<Models />} />
            <Route path="/admin/usage" element={<Usage />} />
            <Route path="/admin/quota" element={<Quota />} />
            <Route path="/admin/auth-files" element={<AuthFiles />} />
            <Route path="/admin/logs" element={<Logs />} />
            <Route path="/admin/playground" element={<Playground />} />
            <Route path="/admin/combos" element={<Combos />} />
            <Route path="/admin/proxies" element={<Proxies />} />
            <Route path="/admin/devora/usage" element={<DevoraUsage />} />
            <Route path="/admin/devora" element={<DevoraWorkspace />} />
          </Route>
        </Route>
        {/* Catch-all: redirect unknown paths to /login */}
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
