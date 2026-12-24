import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Loader2, Trash2, Users, X } from 'lucide-react';
import { api } from '../services/api';
import { ManagedUser } from '../types';

interface Props {
  isOpen: boolean;
  currentUserId: number;
  onClose: () => void;
  onError: (err: unknown) => void;
}

/** A temporary password to hand over; shown once because the server keeps only its hash. */
interface Handover {
  name: string;
  email: string;
  password: string;
  isNew: boolean;
}

const inputClass =
  'block w-full mt-1 px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';

const dateOf = (value: string | null) => (value ? new Date(value).toLocaleDateString('id-ID', { dateStyle: 'medium' }) : '–');

const UsersModal: React.FC<Props> = ({ isOpen, currentUserId, onClose, onError }) => {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [limits, setLimits] = useState({ searches: 0, chats: 0 });
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'user' | 'admin'>('user');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.admin.users();
      setUsers(result.users);
      setLimits(result.limits);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    if (isOpen) load();
    else setHandover(null);
  }, [isOpen, load]);

  if (!isOpen) return null;

  const replace = (updated: ManagedUser) => setUsers((list) => list.map((u) => (u.id === updated.id ? updated : u)));

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setFormError(null);
    try {
      const { user, tempPassword } = await api.admin.createUser({ name, email, role });
      setUsers((list) => [...list, user]);
      setHandover({ name: user.name, email: user.email, password: tempPassword, isNew: true });
      setCopied(false);
      setName('');
      setEmail('');
      setRole('user');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Akun gagal dibuat.');
    } finally {
      setCreating(false);
    }
  };

  /** Runs one action on an account, showing any refusal from the server next to the list. */
  const act = async (user: ManagedUser, action: () => Promise<void>) => {
    setBusyId(user.id);
    setFormError(null);
    try {
      await action();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Perubahan gagal disimpan.');
    } finally {
      setBusyId(null);
    }
  };

  const resetPassword = (user: ManagedUser) => {
    if (!window.confirm(`Atur ulang kata sandi ${user.name}? Kata sandi lamanya tidak berlaku lagi dan ia akan keluar dari semua perangkat.`)) return;
    act(user, async () => {
      const { user: updated, tempPassword } = await api.admin.resetUserPassword(user.id);
      replace(updated);
      setHandover({ name: updated.name, email: updated.email, password: tempPassword, isNew: false });
      setCopied(false);
    });
  };

  const setActive = (user: ManagedUser, isActive: boolean) => {
    if (!isActive && !window.confirm(`Nonaktifkan akun ${user.name}? Ia langsung keluar dan tidak bisa masuk sampai diaktifkan lagi. Datanya tetap tersimpan.`)) return;
    act(user, async () => replace((await api.admin.updateUser(user.id, { isActive })).user));
  };

  const setUserRole = (user: ManagedUser, next: 'user' | 'admin') => {
    if (next === 'admin' && !window.confirm(`Jadikan ${user.name} administrator? Ia bisa mengelola semua akun dan tidak terkena batas pencarian.`)) return;
    act(user, async () => replace((await api.admin.updateUser(user.id, { role: next })).user));
  };

  const remove = (user: ManagedUser) => {
    const data = user.datasets > 0 ? ` beserta ${user.datasets} dataset tersimpannya` : '';
    if (!window.confirm(`Hapus akun ${user.name} (${user.email})${data}? Tindakan ini tidak bisa dibatalkan.`)) return;
    act(user, async () => {
      await api.admin.deleteUser(user.id);
      setUsers((list) => list.filter((u) => u.id !== user.id));
      // A password for an account that no longer exists is of no use.
      setHandover((h) => (h?.email === user.email ? null : h));
    });
  };

  const copyHandover = async () => {
    if (!handover) return;
    const text = `Akun SPSS DataScout\nAlamat: ${window.location.origin}\nEmail: ${handover.email}\nKata sandi sementara: ${handover.password}\nAnda akan diminta membuat kata sandi sendiri saat pertama masuk.`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const linkButton = 'text-xs px-2 py-1 rounded-md hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent';

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto" aria-labelledby="users-title" role="dialog" aria-modal="true">
      <div className="flex items-start sm:items-center justify-center min-h-screen px-4 py-6">
        <div className="fixed inset-0 bg-slate-900/75" aria-hidden="true" onClick={onClose}></div>

        <div className="relative bg-white rounded-lg shadow-xl w-full max-w-4xl p-4 sm:p-6">
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg font-medium text-slate-900 flex items-center" id="users-title">
              <Users className="w-5 h-5 mr-2 text-blue-600" />
              Kelola Pengguna
            </h3>
            <button onClick={onClose} aria-label="Tutup" className="text-slate-400 hover:text-slate-500">
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={create} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto_auto] gap-3 items-end mb-4">
            <label className="block text-sm font-medium text-slate-700">
              Nama
              <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Email
              <input type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Peran
              <select className={inputClass} value={role} onChange={(e) => setRole(e.target.value as 'user' | 'admin')}>
                <option value="user">Pengguna</option>
                <option value="admin">Administrator</option>
              </select>
            </label>
            <button type="submit" disabled={creating} className="flex items-center justify-center bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg px-4 py-2 min-w-[110px]">
              {creating ? <Loader2 className="h-5 w-5 animate-spin" /> : 'Buat akun'}
            </button>
          </form>
          <p className="text-xs text-slate-500 mb-4">
            Akun baru mendapat kata sandi sementara. Pemiliknya diminta membuat kata sandi sendiri saat pertama masuk.
          </p>

          {handover && (
            <div className="mb-4 bg-green-50 border border-green-200 rounded-lg p-4" role="status">
              <p className="text-sm font-medium text-green-900">
                {handover.isNew ? `Akun ${handover.name} sudah dibuat.` : `Kata sandi ${handover.name} sudah diatur ulang.`}
              </p>
              <dl className="mt-2 text-sm text-slate-800 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="text-slate-500">Email</dt>
                <dd className="break-all">{handover.email}</dd>
                <dt className="text-slate-500">Kata sandi sementara</dt>
                <dd className="font-mono font-semibold tracking-wider">{handover.password}</dd>
              </dl>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button onClick={copyHandover} className="flex items-center gap-1.5 text-sm font-medium bg-white border border-green-300 text-green-800 rounded-md px-3 py-1.5 hover:bg-green-100">
                  {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copied ? 'Tersalin' : 'Salin untuk dikirim'}
                </button>
                <span className="text-xs text-slate-600">Catat sekarang: kata sandi ini tidak bisa ditampilkan lagi setelah jendela ditutup.</span>
              </div>
            </div>
          )}

          {formError && <div role="alert" className="mb-4 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">{formError}</div>}

          <div className="overflow-x-auto max-h-[50vh] border border-slate-200 rounded-lg scrollbar-thin">
            {loading && users.length === 0 ? (
              <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
            ) : (
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 sticky top-0">
                  <tr className="text-left text-slate-600">
                    <th className="px-3 py-2 font-semibold">Pengguna</th>
                    <th className="px-3 py-2 font-semibold whitespace-nowrap">Status</th>
                    <th className="px-3 py-2 font-semibold whitespace-nowrap" title="24 jam terakhir">Hari ini</th>
                    <th className="px-3 py-2 font-semibold whitespace-nowrap">Total</th>
                    <th className="px-3 py-2 font-semibold whitespace-nowrap">Terakhir aktif</th>
                    <th className="px-3 py-2 font-semibold"><span className="sr-only">Tindakan</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {users.map((u) => {
                    const isSelf = u.id === currentUserId;
                    const busy = busyId === u.id;
                    return (
                      <tr key={u.id} className={u.isActive ? '' : 'bg-slate-50 text-slate-500'}>
                        <td className="px-3 py-2 min-w-[190px]">
                          <p className="font-medium text-slate-900">
                            {u.name}
                            {isSelf && <span className="font-normal text-slate-500"> (Anda)</span>}
                          </p>
                          <p className="text-xs text-slate-500 break-all">{u.email}</p>
                          <p className="text-xs text-slate-500">Dibuat {dateOf(u.createdAt)}</p>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-col items-start gap-1">
                            <span className={`text-xs px-1.5 py-0.5 rounded-full border ${u.role === 'admin' ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                              {u.role === 'admin' ? 'Administrator' : 'Pengguna'}
                            </span>
                            {!u.isActive && <span className="text-xs px-1.5 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200">Nonaktif</span>}
                            {u.isActive && u.mustChangePassword && (
                              <span className="text-xs px-1.5 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200 whitespace-nowrap">Sandi sementara</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-xs">
                          <p>{u.searchesToday}{u.role === 'admin' ? '' : ` / ${limits.searches}`} pencarian</p>
                          <p>{u.chatsToday}{u.role === 'admin' ? '' : ` / ${limits.chats}`} tanya AI</p>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-xs">
                          <p>{u.searchesTotal} pencarian</p>
                          <p>{u.chatsTotal} tanya AI</p>
                          <p>{u.datasets} dataset</p>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-xs">{u.lastActiveAt ? dateOf(u.lastActiveAt) : 'Belum pernah'}</td>
                        <td className="px-3 py-2">
                          {isSelf ? (
                            <span className="text-xs text-slate-400">–</span>
                          ) : (
                            <div className="flex flex-wrap items-center justify-end gap-1">
                              {busy && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
                              <button disabled={busy} onClick={() => resetPassword(u)} className={`${linkButton} text-slate-700 flex items-center gap-1`}>
                                <KeyRound className="w-3.5 h-3.5" /> Atur ulang sandi
                              </button>
                              <button disabled={busy} onClick={() => setUserRole(u, u.role === 'admin' ? 'user' : 'admin')} className={`${linkButton} text-slate-700`}>
                                {u.role === 'admin' ? 'Jadikan pengguna' : 'Jadikan admin'}
                              </button>
                              <button disabled={busy} onClick={() => setActive(u, !u.isActive)} className={`${linkButton} ${u.isActive ? 'text-amber-700' : 'text-green-700'}`}>
                                {u.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                              </button>
                              <button disabled={busy} onClick={() => remove(u)} aria-label={`Hapus akun ${u.name}`} className={`${linkButton} text-red-600 flex items-center gap-1`}>
                                <Trash2 className="w-3.5 h-3.5" /> Hapus
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            "Hari ini" berarti 24 jam terakhir, sama dengan hitungan batas harian. Administrator tidak terkena batas.
          </p>
        </div>
      </div>
    </div>
  );
};

export default UsersModal;
