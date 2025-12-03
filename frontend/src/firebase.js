// frontend/src/firebase.js

import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

// Tu configuración de Firebase
const firebaseConfig = {
  apiKey: "AIzaSyDvzsnr4g8utxCZ5LuWmwwWR0zKWkKrrNg",
  authDomain: "ujat-regbot.firebaseapp.com",
  projectId: "ujat-regbot",
  storageBucket: "ujat-regbot.firebasestorage.app",
  messagingSenderId: "171462935584",
  appId: "1:171462935584:web:0c0cb50fde9a8d8a3ce845",
  measurementId: "G-S92TTE042F"
};

// Inicializar Firebase
const app = initializeApp(firebaseConfig);

// Exportar Auth y Firestore
export const auth = getAuth(app);
export const db = getFirestore(app);
