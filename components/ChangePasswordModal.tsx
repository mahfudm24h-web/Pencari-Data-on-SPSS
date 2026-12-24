import React, { useState } from 'react';
import { KeyRound, Loader2, X } from 'lucide-react';
import { api } from '../services/api';
import { User } from '../types';

interface Props {
  isOpen: boolean;
  /** True when the account still has a temporary password: the dialog cannot be dismissed. */
  forced: boolean;
  onClose: () => void;
  onChanged: (user: User) => void;
  onLogout: () => void;
}

const inputClass =
  'block w-full mt-1 px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';

const ChangePasswordModal: React.FC<Props> = ({ isOpen, forced, onClose, onChanged, onLogout }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!isOpen) return null;

  const close = () => {
    setCurrent('');
    setNext('');
    setRepeat('');
    setError(null);
    setDone(false);
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== repeat) return setError('Kata sandi baru dan pengulangannya tidak sama.');
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.changePassword(current, next);
      onChanged(user);
      setCurrent('');
      setNext('');
      setRepeat('');
      // A forced change closes by itself once the account is unlocked; otherwise confirm it worked.
      if (!forced) setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kata sandi gagal diganti.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] overflow-y-auto" aria-labelledby="password-title" role="dialog" aria-modal="true">
      <div className="flex items-center justify-center min-h-screen px-4 py-8">
        <div className="fixed inset-0 bg-slate-900/75" aria-hidden="true" onClick={forced ? undefined : close}></div>
        <div className="relative bg-white rounded-lg shadow-xl w-full max-w-sm p-6">
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg font-medium text-slate-900 flex items-center" id="password-title">
              <KeyRound className="w-5 h-5 mr-2 text-blue-600" />
              {forced ? 'Buat kata sandi Anda' : 'Ganti kata sandi'}
            </h3>
            {!forced && (
              <button onClick={close} aria-label="Tutup" className="text-slate-400 hover:text-slate-500">
                <X className="w-5 h-5" />
              </button>
            )}
          </div>

          {done ? (
            <>
              <p className="text-sm bg-green-50 border border-green-200 text-green-800 rounded-lg px-3 py-2">
                Kata sandi sudah diganti. Perangkat lain yang memakai akun ini otomatis keluar.
              </p>
              <button onClick={close} className="mt-4 w-full bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg px-4 py-2">
                Selesai
              </button>
            </>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              {forced && (
                <p className="text-sm text-slate-600">
                  Akun Anda masih memakai kata sandi sementara dari administrator. Ganti dengan kata sandi Anda sendiri
                  untuk mulai memakai aplikasi.
                </p>
              )}
              <label className="block text-sm font-medium text-slate-700">
                {forced ? 'Kata sandi sementara' : 'Kata sandi saat ini'}
                <input type="password" className={inputClass} value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" autoFocus />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Kata sandi baru
                <input type="password" className={inputClass} value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} autoComplete="new-password" />
                <span className="block mt-1 text-xs font-normal text-slate-500">Minimal 8 karakter.</span>
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Ulangi kata sandi baru
                <input type="password" className={inputClass} value={repeat} onChange={(e) => setRepeat(e.target.value)} required minLength={8} autoComplete="new-password" />
              </label>

              {error && <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">{error}</div>}

              <button type="submit" disabled={busy} className="w-full flex items-center justify-center bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg px-4 py-2">
                {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : 'Simpan kata sandi'}
              </button>
              {forced && (
                <button type="button" onClick={onLogout} className="w-full text-sm text-slate-500 hover:text-slate-700">
                  Keluar
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default ChangePasswordModal;
