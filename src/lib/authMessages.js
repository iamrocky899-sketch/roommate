// Plain-English messages for Firebase Auth errors (English-only app).
export function authErrorMessage(err) {
  switch (err?.code) {
    case 'auth/operation-not-allowed':
      return 'Email sign-in is not enabled yet for this app. '
        + 'Please use "Sign in with Google" for now, or continue without signing in.';
    case 'auth/invalid-email':
      return 'That email address does not look correct. Please check it and try again.';
    case 'auth/missing-password':
    case 'auth/weak-password':
      return 'Please choose a password of at least 6 characters.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Please sign in instead.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Email or password is incorrect. Please check and try again, '
        + 'or tap "Forgot password?" below.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a little and try again.';
    case 'auth/network-request-failed':
      return 'No internet connection. Please check your network and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in was cancelled. Please try again.';
    case 'auth/google-native-failed':
      return 'Google sign-in could not finish in the app. Please check your '
        + 'internet and try again, or sign in with email instead.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact the developer.';
    default:
      return 'Sign-in failed. Please check your internet and try again.';
  }
}
