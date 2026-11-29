import { NavLink, Outlet, Route, Routes, Link, useLocation } from 'react-router-dom'
import { useAuth } from './lib/auth.tsx'
import Home from './pages/Home.tsx'
import TaskNew from './pages/TaskNew.tsx'
import TaskDetail from './pages/TaskDetail.tsx'
import Rights from './pages/Rights.tsx'
import RightNew from './pages/RightNew.tsx'
import Wallet from './pages/Wallet.tsx'
import Me from './pages/Me.tsx'
import Admin from './pages/Admin.tsx'
import Login from './pages/Login.tsx'
import Onboarding from './pages/Onboarding.tsx'

function Seal() {
  return (
    <span className="seal" aria-hidden="true">
      <svg width="26" height="26" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="10.5" fill="none" stroke="currentColor" strokeWidth="1.1" />
        <path d="M12 5.5v13M7.6 8.4h8.8M7.6 12h8.8M7.6 15.6h8.8" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      </svg>
    </span>
  )
}

function TopBar() {
  const { user, loading, logout } = useAuth()
  const loc = useLocation()
  const next = encodeURIComponent(loc.pathname + loc.search)
  return (
    <header className="topbar">
      <div className="wrap topbar-inner">
        <Link to="/" className="brand"><Seal /><span><strong>时鉴</strong><em>DAO</em></span></Link>
        <nav className="nav">
          <NavLink to="/" end>任务</NavLink>
          <NavLink to="/rights">权益</NavLink>
          <NavLink to="/wallet">稻米</NavLink>
          <NavLink to="/me">我的</NavLink>
          {user?.isAdmin && <NavLink to="/admin">运营</NavLink>}
        </nav>
        <div className="topbar-right">
          {loading ? <span className="muted small">…</span> : user ? (
            <>
              <span className="who">{user.nickname}</span>
              <button className="linkbtn" onClick={() => void logout()}>退出</button>
            </>
          ) : <Link className="btn btn-sm" to={`/login?next=${next}`}>登录</Link>}
        </div>
      </div>
    </header>
  )
}

function TabBar() {
  const { user } = useAuth()
  return (
    <nav className="tabbar">
      <NavLink to="/" end><span>任务</span></NavLink>
      <NavLink to="/rights"><span>权益</span></NavLink>
      <NavLink to="/tasks/new"><span className="tab-main">发布</span></NavLink>
      <NavLink to="/wallet"><span>稻米</span></NavLink>
      <NavLink to="/me"><span>{user ? '我的' : '登录'}</span></NavLink>
    </nav>
  )
}

function Layout() {
  return (
    <div className="shell">
      <TopBar />
      <main className="main"><Outlet /></main>
      <footer className="footer">
        <div className="wrap footer-inner">
          <div>
            <div className="foot-brand">时鉴 DAO</div>
            <p className="muted small">用时间去见证，用互鉴建立信任，用平权保证每个人都有机会。</p>
          </div>
          <div className="foot-links">
            <a href="https://xjdao.net" target="_blank" rel="noreferrer">乡建 DAO</a>
            <Link to="/rights">稻米规则</Link>
          </div>
        </div>
      </footer>
      <TabBar />
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="tasks/new" element={<TaskNew />} />
        <Route path="tasks/:id" element={<TaskDetail />} />
        <Route path="rights" element={<Rights />} />
        <Route path="rights/new" element={<RightNew />} />
        <Route path="wallet" element={<Wallet />} />
        <Route path="me" element={<Me />} />
        <Route path="admin" element={<Admin />} />
        <Route path="login" element={<Login />} />
        <Route path="onboarding" element={<Onboarding />} />
        <Route path="*" element={<div className="wrap page"><h1>走错了</h1><p><Link to="/">回首页</Link></p></div>} />
      </Route>
    </Routes>
  )
}
