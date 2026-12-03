import { useEffect, useState } from 'react';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  updatePassword,
  updateProfile,
  verifyBeforeUpdateEmail,
  type User,
} from 'firebase/auth';
import {
  CheckCircle2,
  Clock,
  Database,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  RefreshCw,
  ShieldAlert,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import { updateUserDisplayName } from '../lib/studyStorage';

interface ProfileModalProps {
  isOpen: boolean;
  user: User | null;
  totalCompletedPomodoros: number;
  totalFocusMinutes: number;
  memoryCount: number;
  onClose: () => void;
  onOpenAuth: () => void;
  onSignOut: () => Promise<void>;
  onUserUpdated: () => Promise<void>;
  onResendVerification: () => Promise<void>;
  onRefreshVerification: () => Promise<void>;
  onClearCache: () => Promise<{ clearedEntries: number }>;
  onClearAllLocalData: () => Promise<void>;
}

function getAuthErrorMessage(err: unknown, fallback: string): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/requires-recent-login':
      return 'For security, please enter your current password (or re-verify with Google) and try again.';
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Current password is incorrect.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/email-already-in-use':
      return 'That email address is already linked to another account.';
    case 'auth/weak-password':
      return 'New password must be at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/popup-closed-by-user':
      return 'Re-authentication popup was closed before completing.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the verification popup. Please allow popups for this site and try again.';
    case 'auth/cancelled-popup-request':
      return 'Verification popup was cancelled because another window opened. Please try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Google popup re-authentication.';
    case 'auth/operation-not-allowed':
      return 'This email update method requires verification enabled in Firebase Console.';
    default:
      return err instanceof Error ? err.message : fallback;
  }
}

export function ProfileModal({
  isOpen,
  user,
  totalCompletedPomodoros,
  totalFocusMinutes,
  memoryCount,
  onClose,
  onOpenAuth,
  onSignOut,
  onUserUpdated,
  onResendVerification,
  onRefreshVerification,
  onClearCache,
  onClearAllLocalData,
}: ProfileModalProps) {
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailCurrentPassword, setEmailCurrentPassword] = useState('');
  const [pwCurrentPassword, setPwCurrentPassword] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDisplayNameInput(user?.displayName || '');
    setNewEmailInput('');
    setEmailCurrentPassword('');
    setPwCurrentPassword('');
    setNewPasswordInput('');
    setConfirmPasswordInput('');
    setStatusMessage(null);
    setErrorMessage(null);
    setConfirmClearAll(false);
  }, [isOpen, user?.displayName, user?.email]);

  if (!isOpen) return null;

  const hasPasswordProvider = Boolean(
    user?.providerData?.some((p) => p.providerId === 'password')
  );
  const hasGoogleProvider = Boolean(
    user?.providerData?.some((p) => p.providerId === 'google.com')
  );

  const initials = (user?.displayName || user?.email || 'C')
    .trim()
    .charAt(0)
    .toUpperCase();

  const reauthenticateCurrentUser = async (currentPassword?: string) => {
    if (!user) return;
    if (hasPasswordProvider && user.email) {
      if (!currentPassword) {
        throw new Error('Please enter your current password to confirm this change.');
      }
      const cred = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, cred);
    } else if (hasGoogleProvider) {
      await reauthenticateWithPopup(user, googleProvider);
    }
  };

  const handleSaveDisplayName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const trimmed = displayNameInput.trim();
    if (!trimmed) {
      setErrorMessage('Display name cannot be empty.');
      return;
    }

    setBusyAction('name');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await updateProfile(user, { displayName: trimmed.slice(0, 120) });
      if (user.emailVerified) {
        try {
          await updateUserDisplayName(user.uid, trimmed);
        } catch {
          // Firestore profile doc may not exist yet; auth profile is already updated
        }
      }
      await onUserUpdated();
      setStatusMessage('Display name updated.');
    } catch (err) {
      setErrorMessage(getAuthErrorMessage(err, 'Could not update display name.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangeEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const trimmedEmail = newEmailInput.trim();
    if (!trimmedEmail) {
      setErrorMessage('Please enter a new email address.');
      return;
    }
    if (user.email && trimmedEmail.toLowerCase() === user.email.toLowerCase()) {
      setErrorMessage('The new email matches your current email.');
      return;
    }

    setBusyAction('email');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      if (hasPasswordProvider) {
        await reauthenticateCurrentUser(emailCurrentPassword);
      }
      try {
        await verifyBeforeUpdateEmail(user, trimmedEmail);
      } catch (err) {
        const code = (err as { code?: string })?.code || '';
        if (code === 'auth/requires-recent-login') {
          await reauthenticateCurrentUser(emailCurrentPassword);
          await verifyBeforeUpdateEmail(user, trimmedEmail);
        } else {
          throw err;
        }
      }
      setNewEmailInput('');
      setEmailCurrentPassword('');
      setStatusMessage(
        `Verification link sent to ${trimmedEmail}. Open the link in your inbox to finish updating your email.`
      );
    } catch (err) {
      setErrorMessage(getAuthErrorMessage(err, 'Could not initiate email change.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (newPasswordInput.length < 6) {
      setErrorMessage('New password must be at least 6 characters.');
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setErrorMessage('New passwords do not match.');
      return;
    }

    setBusyAction('password');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await reauthenticateCurrentUser(pwCurrentPassword);
      await updatePassword(user, newPasswordInput);
      setPwCurrentPassword('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      setStatusMessage('Password updated successfully.');
    } catch (err) {
      setErrorMessage(getAuthErrorMessage(err, 'Could not update password.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendResetEmail = async () => {
    if (!user?.email) return;
    setBusyAction('reset');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await sendPasswordResetEmail(auth, user.email);
      setStatusMessage(`Password reset email sent to ${user.email}.`);
    } catch (err) {
      setErrorMessage(getAuthErrorMessage(err, 'Could not send password reset email.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearCacheClick = async () => {
    setBusyAction('cache');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await onClearCache();
      setStatusMessage(
        `App cache cleared (${result.clearedEntries} cached store${result.clearedEntries === 1 ? '' : 's'} & temporary session data removed). Long-term memory was kept safe.`
      );
    } catch {
      setErrorMessage('Could not clear all browser caches.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearAllClick = async () => {
    setBusyAction('clearAll');
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onClearAllLocalData();
      setConfirmClearAll(false);
      setStatusMessage('All browser caches, current chat draft, and encrypted local memory cleared.');
    } catch {
      setErrorMessage('Could not clear all local data.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
    >
      <div className="w-full max-w-lg max-h-[88dvh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-slate-900 dark:bg-indigo-600 text-white flex items-center justify-center text-sm font-semibold shrink-0">
              {user ? initials : <UserIcon className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h2 id="profile-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                {user ? user.displayName || 'Study Profile' : 'Profile & Cache'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {user ? user.email || 'Signed in account' : 'Manage local cache and account settings'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile settings"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
          {statusMessage && (
            <div className="p-3 text-xs text-emerald-900 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 rounded-lg leading-relaxed">
              {statusMessage}
            </div>
          )}

          {errorMessage && (
            <div className="p-3 text-xs text-rose-900 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 rounded-lg leading-relaxed">
              {errorMessage}
            </div>
          )}

          {user ? (
            <>
              {/* Account Summary & Stats */}
              <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs">
                    {user.emailVerified ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Email verified · Cloud sync active</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Email not verified</span>
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {hasGoogleProvider && hasPasswordProvider
                      ? 'Google & Email'
                      : hasGoogleProvider
                        ? 'Google Sign-In'
                        : 'Email & Password'}
                  </span>
                </div>

                {!user.emailVerified && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void onResendVerification()}
                      className="px-2.5 py-1 text-xs font-medium text-amber-900 dark:text-amber-200 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-md hover:bg-amber-100 dark:hover:bg-amber-900/50 cursor-pointer"
                    >
                      Resend Verification
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRefreshVerification()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-amber-700 rounded-md hover:bg-amber-800 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>I Verified</span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/80 dark:border-slate-700">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Focus Blocks</div>
                    <div className="text-sm font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                      {totalCompletedPomodoros}
                    </div>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                      <span>Total Focus</span>
                    </div>
                    <div className="text-sm font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums mt-0.5">
                      {totalFocusMinutes} min
                    </div>
                  </div>
                </div>
              </div>

              {/* Display Name */}
              <form onSubmit={handleSaveDisplayName} className="space-y-2.5">
                <label className="block">
                  <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Display Name
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={displayNameInput}
                      onChange={(e) => setDisplayNameInput(e.target.value)}
                      maxLength={120}
                      placeholder="Your name"
                      className="flex-1 min-w-0 px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
                    />
                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {busyAction === 'name' ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </label>
              </form>

              {/* Change Email */}
              <form
                onSubmit={handleChangeEmail}
                className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <Mail className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                  <span>Change Email Address</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  We will send a verification link to your new email before switching your sign-in address.
                </p>
                <input
                  type="email"
                  value={newEmailInput}
                  onChange={(e) => setNewEmailInput(e.target.value)}
                  placeholder="new-email@example.com"
                  className="w-full px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
                />
                {hasPasswordProvider && (
                  <input
                    type="password"
                    value={emailCurrentPassword}
                    onChange={(e) => setEmailCurrentPassword(e.target.value)}
                    placeholder="Current password (required to change email)"
                    className="w-full px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
                  />
                )}
                <button
                  type="submit"
                  disabled={busyAction !== null || !newEmailInput.trim()}
                  className="px-3.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === 'email' ? 'Sending verification...' : 'Send Email Change Link'}
                </button>
              </form>

              {/* Password Management (for Email/Password accounts) */}
              {hasPasswordProvider && (
                <form
                  onSubmit={handleChangePassword}
                  className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                      <KeyRound className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                      <span>Change Password</span>
                    </div>
                    {user.email && (
                      <button
                        type="button"
                        onClick={() => void handleSendResetEmail()}
                        disabled={busyAction !== null}
                        className="text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-300 hover:underline cursor-pointer disabled:opacity-50"
                      >
                        Send reset email
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    value={pwCurrentPassword}
                    onChange={(e) => setPwCurrentPassword(e.target.value)}
                    placeholder="Current password"
                    className="w-full px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="password"
                      minLength={6}
                      value={newPasswordInput}
                      onChange={(e) => setNewPasswordInput(e.target.value)}
                      placeholder="New password (min 6 chars)"
                      className="w-full px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
                    />
                    <input
                      type="password"
                      minLength={6}
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      placeholder="Confirm new password"
                      className="w-full px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyAction !== null || !pwCurrentPassword || !newPasswordInput}
                    className="px-3.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                  >
                    {busyAction === 'password' ? 'Updating password...' : 'Update Password'}
                  </button>
                </form>
              )}
            </>
          ) : (
            <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-4 space-y-3">
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Sign in to sync your study profile
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Create an account or sign in with Google or email to edit your profile name, change your email, and sync Pomodoro sessions across devices.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAuth();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In / Create Account</span>
              </button>
            </div>
          )}

          {/* Storage & Clear Cache Section (Always available) */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Database className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                <span>Cache & Local Storage</span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {memoryCount} saved memor{memoryCount === 1 ? 'y' : 'ies'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Clear browser cache, cached voice audio, temporary session storage, and cached local chat drafts without deleting your encrypted long-term memory.
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleClearCacheClick()}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                <span>{busyAction === 'cache' ? 'Clearing Cache...' : 'Clear Cache'}</span>
              </button>

              {confirmClearAll ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleClearAllClick()}
                    disabled={busyAction !== null}
                    className="px-3 py-2 text-xs font-medium text-white bg-rose-600 rounded-lg hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                  >
                    Confirm Reset All
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="px-2.5 py-2 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-300 bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/60 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Reset All Local Data</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between gap-3 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={async () => {
                await onSignOut();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          ) : (
            <span className="text-xs text-slate-400">Guest mode</span>
          )}

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
