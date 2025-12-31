// Copy this file to config.js and fill in your Firebase project config.
// Use Firebase Console > Project settings > Your apps > SDK setup and configuration.
// Keep this public; security relies on Firestore rules, not secret keys here.

// Expose as a global for app.js (ES module) to read via window.FIREBASE_CONFIG
window.FIREBASE_CONFIG = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.appspot.com",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
};
