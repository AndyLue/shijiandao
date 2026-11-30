import { useState } from 'react'
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom'
import Chat from './pages/Chat.tsx'
import Tasks from './pages/Tasks.tsx'
import CreateTask from './pages/CreateTask.tsx'
import TaskDetail from './pages/TaskDetail.tsx'
import { CreateActivity, ActivityDetail } from './pages/Activity.tsx'
import Chain from './pages/Chain.tsx'
import NewPractice from './pages/NewPractice.tsx'
import Me from './pages/Me.tsx'
import EditProfile from './pages/EditProfile.tsx'
import ActivityRecord from './pages/ActivityRecord.tsx'
import Pay from './pages/Pay.tsx'
import Login from './pages/Login.tsx'
import { useAuth } from './lib/auth.tsx'

function Mark() {
  return (
    <svg width="30" height="22" viewBox="0 0 30 22" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="15" cy="11" r="10.25" />
      <ellipse cx="15" cy="11" rx="14.25" ry="3.75" />
    </svg>
  )
}

function Top() {
  const { user, loading, logout } = useAuth()
  return (
    <header className="sj-top">
      <Link to="/chat" className="sj-brand" aria-label="时鉴 DAO">
        <Mark />
        <span><b>时鉴</b><em>DAO</em></span>
      </Link>
      <div className="sj-top-right">
        <span className="sj-coords">DALI / 25.61°N 100.27°E</span>
        {loading ? <span>…</span> : user ? (
          <>
            <span className="sj-user">
              <Link to="/me"><b>{user.nickname}</b></Link>
              <button type="button" className="sj-quiet" onClick={() => void logout()}>退出</button>
            </span>
            <Link className="sj-pill" to="/me">大理 · 在线</Link>
          </>
        ) : <Link className="sj-btn ghost" to="/login">登录</Link>}
      </div>
    </header>
  )
}

function TabIcon({ name }: { name: 'ai' | 'rec' | 'chain' | 'me' }) {
  const paths = {
    ai: <path d="M12 3l1.7 5.6L19.5 10l-5.8 1.4L12 17l-1.7-5.6L4.5 10l5.8-1.4z" />,
    rec: <><path d="M5 19v-7M12 19V6M19 19v-5" /></>,
    chain: <><path d="M9.6 14.4l4.8-4.8" /><path d="M7.8 16.2a3.9 3.9 0 010-5.5l1.5-1.5" /><path d="M16.2 7.8a3.9 3.9 0 010 5.5l-1.5 1.5" /></>,
    me: <><circle cx="12" cy="8" r="3.3" /><path d="M5.6 19c.8-3.1 3.3-4.9 6.4-4.9s5.6 1.8 6.4 4.9" /></>,
  }
  return (
    <span className="sj-tab-ico" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {paths[name]}
      </svg>
    </span>
  )
}

function Dock() {
  const item = (to: string, label: string, icon: 'ai' | 'rec' | 'chain' | 'me') => (
    <NavLink to={to} className={({ isActive }) => (isActive ? 'active' : '')}>
      <TabIcon name={icon} />
      <span>{label}</span>
    </NavLink>
  )
  return (
    <nav className="sj-dock" aria-label="主导航">
      {item('/chat', 'AI', 'ai')}
      {item('/tasks', '推荐', 'rec')}
      {item('/chain', '实践链', 'chain')}
      {item('/me', '我的', 'me')}
    </nav>
  )
}

function OnboardingRedirect() {
  const loc = useLocation()
  const next = new URLSearchParams(loc.search).get('next')
  const to = next && next.startsWith('/') && !next.startsWith('//') ? next : '/me'
  return <Navigate to={to} replace />
}

function Layout() {
  const loc = useLocation()
  const [chatFullscreen, setChatFullscreen] = useState(false)
  const immersive = loc.pathname === '/chat' && chatFullscreen
  const bare = loc.pathname === '/login' || loc.pathname === '/tasks/new' || loc.pathname === '/activities/new' || loc.pathname === '/chain/new' || loc.pathname === '/me/edit'
  return (
    <div className={`sj-shell${immersive ? ' chat-fullscreen' : ''}`}>
      {!immersive && <Top />}
      <main className={`sj-main${bare ? ' bare' : ''}`}><Outlet context={setChatFullscreen} /></main>
      {!bare && !immersive && <Dock />}
    </div>
  )
}

function PersonalChain() {
  const { user, loading } = useAuth()
  if (loading) return <div className="sj-page"><div className="sj-empty-block">加载中…</div></div>
  return <Chain key={user?.id ?? 'anonymous'} />
}

function AuthActivityDetail() {
  const { id } = useParams()
  const { user, loading } = useAuth()
  if (loading) return <div className="sj-page"><div className="sj-empty-block">加载中…</div></div>
  return <ActivityDetail key={`${user?.id ?? 'anonymous'}:${id}`} />
}

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to="/chat" replace />} />
        <Route path="home" element={<Navigate to="/chat" replace />} />
        <Route path="tasks" element={<Tasks />} />
        <Route path="tasks/new" element={<CreateTask />} />
        <Route path="tasks/:id" element={<TaskDetail />} />
        <Route path="activities/new" element={<CreateActivity />} />
        <Route path="activities/:id" element={<AuthActivityDetail />} />
        <Route path="chain" element={<PersonalChain />} />
        <Route path="chain/new" element={<NewPractice />} />
        <Route path="chain/record/:id" element={<ActivityRecord />} />
        <Route path="chat" element={<Chat />} />
        <Route path="me" element={<Me />} />
        <Route path="me/edit" element={<EditProfile />} />
        <Route path="pay/:handle" element={<Pay />} />
        <Route path="login" element={<Login />} />
        <Route path="onboarding" element={<OnboardingRedirect />} />
        <Route path="*" element={<div className="sj-page"><div className="sj-empty-block"><h1>走错了</h1><p><Link to="/chat">回 AI</Link></p></div></div>} />
      </Route>
    </Routes>
  )
}
