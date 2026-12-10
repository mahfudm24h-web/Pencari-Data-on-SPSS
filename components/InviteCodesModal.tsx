import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Loader2, UserPlus, X } from 'lucide-react';
import { api } from '../services/api';
import { InviteCode } from '../types';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onError: (err: unknown) => void;
}

const STATUS_LABEL: Record<InviteCode['status'], { text: string; className: string }> = {
  active: { text: 'Aktif', className: 'bg-green-50 text-green-700 border-green-200' },
  used: { text: 'Habis dipakai', className: 'bg-slate-100 text-slate-600 border-slate-200' },
  expired: { text: 'Kedaluwarsa', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  revoked: { text: 'Dicabut', className: 'bg-red-50 text-red-700 border-red-200' },
};

const inviteLink = (code: string) => `${window.location.origin}/?invite=${encodeURIComponent(code)}`;

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const InviteCodesModal: React.FC<Props> = ({ isOpen, onClose, onError }) => {
  const [invites, setInvites] = useState<InviteCode[]>([]);
  const [inviteRequired, setInviteRequired] = useState(true);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const [maxUses, setMaxUses] = useState(1);
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.admin.invites();
      setInvites(result.invites);
      setInviteRequired(result.inviteRequired);
      setAllowRegistration(result.allowRegistration);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  if (!isOpen) return null;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setFormError(null);
    try {
      const { invite } = await api.admin.createInvite({ maxUses, expiresInDays, note });
      setInvites((list) => [invite, ...list]);
      setNote('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Kode undangan gagal dibuat.');
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (invite: InviteCode) => {
    if (!window.confirm(`Cabut kode ${invite.code}? Akun yang sudah dibuat dengan kode ini tetap bisa masuk.`)) return;
    try {
      const { invite: updated } = await api.admin.revokeInvite(invite.id);
      setInvites((list) => list.map((i) => (i.id === updated.id ? updated : i)));
    } catch (err) {
      onError(err);
    }
  };

  const copy = async (key: string, text: string) => {
    if (await copyText(text)) {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000);
    }
  };

  const inputClass =
    'block w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent';

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto" aria-labelledby="invite-title" role="dialog" aria-modal="true">
      <div className="flex items-center justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 bg-slate-900/75 transition-opacity" aria-hidden="true" onClick={onClose}></div>
        <span className="hidden sm:inline-block sm:align-middle sm:h-screen" aria-hidden="true">&#8203;</span>

        <div className="inline-block align-bottom bg-white rounded-lg text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-2xl sm:w-full">
          <div className="bg-white px-4 pt-5 pb-4 sm:p-6">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg leading-6 font-medium text-slate-900 flex items-center" id="invite-title">
                <UserPlus className="w-5 h-5 mr-2 text-blue-600" />
                Kode Undangan
              </h3>
              <button onClick={onClose} aria-label="Tutup" className="text-slate-400 hover:text-slate-500">
                <X className="w-5 h-5" />
              </button>
            </div>

            {!allowRegistration ? (
              <p className="mb-4 text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                Pendaftaran sedang ditutup (ALLOW_REGISTRATION=false), jadi kode undangan belum bisa dipakai.
              </p>
            ) : !inviteRequired ? (
              <p className="mb-4 text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                Pendaftaran sedang terbuka untuk siapa saja (INVITE_REQUIRED=false). Kode tetap bisa dibuat, tetapi belum diwajibkan.
              </p>
            ) : (
              <p className="mb-4 text-sm text-slate-600">
                Orang baru hanya bisa mendaftar dengan kode dari daftar ini. Bagikan kodenya, atau tautan yang sudah berisi kode.
              </p>
            )}

            <form onSubmit={create} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end mb-5">
              <label className="block text-sm font-medium text-slate-700">
                Dipakai
                <input
                  type="number" min={1} max={1000} required className={`${inputClass} mt-1`}
                  value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))}
                />
                <span className="block mt-1 text-xs font-normal text-slate-500">kali</span>
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Berlaku
                <input
                  type="number" min={0} max={365} required className={`${inputClass} mt-1`}
                  value={expiresInDays} onChange={(e) => setExpiresInDays(Number(e.target.value))}
                />
                <span className="block mt-1 text-xs font-normal text-slate-500">hari (0 = tanpa batas)</span>
              </label>
              <label className="block text-sm font-medium text-slate-700 sm:col-span-2">
                Catatan
                <input
                  className={`${inputClass} mt-1`} maxLength={200} placeholder="Misalnya: kelas statistik A"
                  value={note} onChange={(e) => setNote(e.target.value)}
                />
                <span className="block mt-1 text-xs font-normal text-slate-500">Hanya terlihat oleh administrator.</span>
              </label>
              <button
                type="submit" disabled={creating}
                className="sm:col-span-4 flex items-center justify-center bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg px-4 py-2 transition-colors"
              >
                {creating ? <Loader2 className="h-5 w-5 animate-spin" /> : 'Buat kode undangan'}
              </button>
              {formError && (
                <div className="sm:col-span-4 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">{formError}</div>
              )}
            </form>

            <div className="max-h-[45vh] overflow-y-auto pr-1 scrollbar-thin">
              {loading && invites.length === 0 ? (
                <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
              ) : invites.length === 0 ? (
                <p className="text-center text-sm text-slate-500 py-8 border-2 border-dashed border-slate-200 rounded-lg">
                  Belum ada kode undangan.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {invites.map((invite) => {
                    const status = STATUS_LABEL[invite.status];
                    return (
                      <li key={invite.id} className="py-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-sm font-semibold text-slate-900 tracking-wider">{invite.code}</span>
                              <span className={`text-xs px-1.5 py-0.5 rounded-full border ${status.className}`}>{status.text}</span>
                            </div>
                            <p className="text-xs text-slate-500 mt-1">
                              Dipakai {invite.usedCount} dari {invite.maxUses}
                              {' · '}
                              {invite.expiresAt
                                ? `berlaku sampai ${new Date(invite.expiresAt).toLocaleDateString('id-ID')}`
                                : 'tanpa batas waktu'}
                              {invite.note && ` · ${invite.note}`}
                            </p>
                          </div>
                          {invite.status === 'active' && (
                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button
                                onClick={() => copy(`c${invite.id}`, invite.code)}
                                className="flex items-center gap-1 text-xs px-2 py-1 rounded-md text-slate-600 hover:bg-slate-100"
                                aria-label={`Salin kode ${invite.code}`}
                              >
                                {copied === `c${invite.id}` ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
                                Kode
                              </button>
                              <button
                                onClick={() => copy(`l${invite.id}`, inviteLink(invite.code))}
                                className="flex items-center gap-1 text-xs px-2 py-1 rounded-md text-slate-600 hover:bg-slate-100"
                                aria-label={`Salin tautan undangan ${invite.code}`}
                              >
                                {copied === `l${invite.id}` ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
                                Tautan
                              </button>
                              <button
                                onClick={() => revoke(invite)}
                                className="text-xs px-2 py-1 rounded-md text-red-600 hover:bg-red-50"
                              >
                                Cabut
                              </button>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default InviteCodesModal;
