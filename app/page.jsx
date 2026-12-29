'use client';
import { useState, useEffect, useRef, useCallback } from 'react';

const KEYPAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];

export default function Login() {
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [user, setUser] = useState(null);
  const [error, setError] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const userInputRef = useRef(null);

  useEffect(() => {
    fetch('/api/session', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(x => setUser(x?.user || null))
      .catch(() => {});
  }, []);

  const triggerFail = useCallback(message => {
    setError(message);
    setBad(true);
    pending.current = true;
    setTimeout(() => {
      setPin('');
      setBad(false);
      pending.current = false;
    }, 450);
  }, []);

  const submit = useCallback(async currentPin => {
    if (pending.current || currentPin.length !== 4) return;
    if (!username.trim()) {
      triggerFail('กรอกชื่อผู้ใช้งานก่อน');
      userInputRef.current?.focus();
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, pin: currentPin })
      });
      const x = await r.json();
      if (!r.ok) throw Error(x.error);
      setUser(x.user);
      setPin('');
      pending.current = false;
    } catch (e) {
      pending.current = false;
      triggerFail(e.message || 'ชื่อผู้ใช้หรือ PIN ไม่ถูกต้อง');
    } finally {
      setBusy(false);
    }
  }, [username, triggerFail]);

  const pushDigit = useCallback(d => {
    if (pending.current || busy) return;
    setError('');
    setPin(prev => {
      if (prev.length >= 4) return prev;
      const next = prev + d;
      if (next.length === 4) {
        setTimeout(() => submit(next), 90);
      }
      return next;
    });
  }, [busy, submit]);

  const popDigit = useCallback(() => {
    if (pending.current || busy) return;
    setPin(prev => prev.slice(0, -1));
  }, [busy]);

  useEffect(() => {
    function onKeyDown(e) {
      if (user) return;
      if (document.activeElement === userInputRef.current) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        pushDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        popDigit();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user, pushDigit, popDigit]);

  async function logout() {
    try {
      const r = await fetch('/api/session', { method: 'DELETE' });
      if (!r.ok) throw Error();
      setUser(null);
    } catch {
      setError('ออกจากระบบไม่สำเร็จ กรุณาลองใหม่');
    }
  }

  return (
    <main>
      <aside>
        <div className="hero">
          <div className="brand">
            <b>W</b>
            <span>WAROX POS</span>
          </div>
          <h1>
            จัดการร้านง่าย
            <br />
            ในหน้าจอเดียว
          </h1>
        </div>
      </aside>
      <section>
        <div className="panel">
          {user ? (
            <div className="session">
              <h2>เข้าสู่ระบบสำเร็จ</h2>
              <div className="badge">
                {user.username} · {user.role}
              </div>
              <p>ระบบ 01 — Login</p>
              <button type="button" className="btn-primary" onClick={logout}>
                ออกจากระบบ
              </button>
            </div>
          ) : (
            <form onSubmit={e => e.preventDefault()} noValidate>
              <h2>เข้าสู่ระบบ</h2>
              <label htmlFor="username">
                ชื่อผู้ใช้งาน
                <input
                  id="username"
                  ref={userInputRef}
                  autoComplete="username"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      userInputRef.current?.blur();
                    }
                  }}
                  placeholder="Username"
                  required
                />
              </label>
              <div
                className={bad ? 'pin-dots bad' : 'pin-dots'}
                role="status"
                aria-label={`กรอก PIN แล้ว ${pin.length} จาก 4 หลัก`}
              >
                {[0, 1, 2, 3].map(i => (
                  <span key={i} className={i < pin.length ? 'filled' : ''} />
                ))}
              </div>
              <div className="keypad" aria-label="แป้น PIN">
                {KEYPAD.map((n, i) =>
                  n ? (
                    <button
                      key={i}
                      disabled={busy}
                      type="button"
                      className={n === '⌫' ? 'del' : undefined}
                      aria-label={n === '⌫' ? 'ลบตัวเลข' : n}
                      onClick={() => (n === '⌫' ? popDigit() : pushDigit(n))}
                    >
                      {n}
                    </button>
                  ) : (
                    <span key={i} />
                  )
                )}
              </div>
              <p role="alert" className="error">
                {error}
              </p>
              <div className="hints">
                <small>
                  {busy
                    ? 'กำลังตรวจสอบ…'
                    : 'กรอก PIN ครบ 4 หลักเพื่อเข้าสู่ระบบอัตโนมัติ'}
                </small>
                <small>ลืมรหัสผ่าน? ติดต่อ Owner หรือ Manager</small>
              </div>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}
