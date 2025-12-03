// frontend/src/App.jsx
import { useEffect, useState } from 'react';
import './App.css';
import { auth, db } from './firebase';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut
} from 'firebase/auth';
import {
  doc,
  setDoc,
  serverTimestamp,
  collection,
  addDoc,
  updateDoc,
  getDocs,
  query,
  orderBy,
  onSnapshot,
  writeBatch
} from 'firebase/firestore';

/* Mensaje de bienvenida fijo */
const INITIAL_GREETING = {
  id: 'welcome',
  sender: 'bot',
  text: 'Hola, soy UJAT RegBot. Por ahora soy un demo, pero pronto responderé según los reglamentos de la UJAT-DACYTI. ¿Qué te gustaría preguntar?'
};

/* === Componente de CHAT (con historial) === */

function Chat({ user }) {
  const [messages, setMessages] = useState([INITIAL_GREETING]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [conversationId, setConversationId] = useState(null);
  const [conversations, setConversations] = useState([]);

  /* Escuchar en tiempo real la lista de conversaciones del usuario */
  useEffect(() => {
    const convRef = collection(db, 'users', user.uid, 'conversations');
    const qConv = query(convRef, orderBy('updatedAt', 'desc'));

    const unsubscribe = onSnapshot(qConv, (snap) => {
      const convs = snap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }));
      setConversations(convs);
    });

    return () => unsubscribe();
  }, [user.uid]);

  // Crea una conversación en Firestore si aún no existe
  const ensureConversation = async (firstUserMessage) => {
    if (conversationId) return conversationId;

    const convRef = await addDoc(
      collection(db, 'users', user.uid, 'conversations'),
      {
        title: firstUserMessage.slice(0, 80),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      }
    );

    setConversationId(convRef.id);
    return convRef.id;
  };

  // Guarda un mensaje en Firestore
  const saveMessage = async (convId, sender, text) => {
    await addDoc(
      collection(db, 'users', user.uid, 'conversations', convId, 'messages'),
      {
        sender,
        text,
        createdAt: serverTimestamp()
      }
    );

    // Actualizar la fecha de actualización de la conversación
    const convRef = doc(db, 'users', user.uid, 'conversations', convId);
    await updateDoc(convRef, {
      updatedAt: serverTimestamp()
    });
  };

  // Cargar mensajes de una conversación desde Firestore
  const handleSelectConversation = async (conv) => {
    setError('');
    setLoading(true);
    try {
      const convId = conv.id;
      setConversationId(convId);

      const msgsRef = collection(
        db,
        'users',
        user.uid,
        'conversations',
        convId,
        'messages'
      );
      const qMsgs = query(msgsRef, orderBy('createdAt', 'asc'));
      const snap = await getDocs(qMsgs);

      const firestoreMsgs = snap.docs.map(d => {
        const data = d.data();
        return {
          id: d.id,
          sender: data.sender,
          text: data.text || ''
        };
      });

      setMessages([INITIAL_GREETING, ...firestoreMsgs]);
    } catch (err) {
      console.error(err);
      setError('No se pudieron cargar los mensajes: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  // Empezar una conversación nueva
  const handleNewConversation = () => {
    setConversationId(null);
    setMessages([INITIAL_GREETING]);
    setError('');
  };

  // Eliminar una conversación (y sus mensajes)
  const handleDeleteConversation = async (convId) => {
    const confirma = window.confirm(
      '¿Seguro que quieres eliminar esta conversación?\nEsta acción no se puede deshacer.'
    );
    if (!confirma) return;

    setLoading(true);
    setError('');

    try {
      const batch = writeBatch(db);

      // Borrar todos los mensajes de la subcolección
      const msgsRef = collection(
        db,
        'users',
        user.uid,
        'conversations',
        convId,
        'messages'
      );
      const snap = await getDocs(msgsRef);
      snap.forEach(docSnap => {
        batch.delete(docSnap.ref);
      });

      // Borrar el documento de la conversación
      const convRef = doc(db, 'users', user.uid, 'conversations', convId);
      batch.delete(convRef);

      await batch.commit();

      // Si estábamos viendo esa conversación, limpiamos el chat
      if (convId === conversationId) {
        handleNewConversation();
      }
    } catch (err) {
      console.error(err);
      setError('No se pudo eliminar la conversación: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  // === handleSend ACTUALIZADO PARA EL BACKEND NUEVO ===
  const handleSend = async () => {
    if (!input.trim() || loading) return;

    const userText = input.trim();
    setInput('');
    setError('');

    const newUserMsg = {
      id: Date.now(),
      sender: 'user',
      text: userText,
    };
    setMessages((prev) => [...prev, newUserMsg]);
    setLoading(true);

    try {
      // 1) Asegurar conversación en Firestore (crearla si no existe)
      const convId = await ensureConversation(userText);

      // 2) Guardar mensaje del usuario
      await saveMessage(convId, 'user', userText);

      // 3) Preparar historial para el backend (sin el mensaje de bienvenida fijo)
      const historyForModel = messages
        .filter((m) => m.id !== 'welcome') // quitamos el saludo fijo
        .map((m) => ({
          role: m.sender === 'user' ? 'user' : 'assistant',
          content: m.text,
        }));

      // 4) Llamar al backend /api/chat
      const res = await fetch('http://localhost:3000/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: userText,
          history: historyForModel,
        }),
      });

      if (!res.ok) {
        // Intentamos leer el error que mandó el backend
        let detail = '';
        try {
          const errData = await res.json();
          detail = errData.error || '';
        } catch (_) {
          detail = await res.text();
        }
        throw new Error(detail || `HTTP ${res.status}`);
      }

      const data = await res.json();

      const botText =
        data.reply ||
        'Lo siento, no pude generar una respuesta en este momento.';

      const botMsg = {
        id: Date.now() + 1,
        sender: 'bot',
        text: botText,
      };

      setMessages((prev) => [...prev, botMsg]);

      // 5) Guardar mensaje del bot
      await saveMessage(convId, 'bot', botText);
    } catch (err) {
      console.error(err);
      setError('Hubo un error al hablar con el servidor: ' + err.message);
    } finally {
      setLoading(false);
    }
  };



  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <>
      <header className="app-header">
        <h1>UJAT RegBot</h1>
        <p>Demo de chat · Frontend ↔ Backend ↔ Gemini</p>
        <p style={{ fontSize: '0.8rem', color: '#9ca3af' }}>
          Sesión iniciada como <strong>{user.email}</strong>{' '}
          <button
            onClick={() => signOut(auth)}
            style={{
              marginLeft: '0.5rem',
              fontSize: '0.75rem',
              background: 'transparent',
              border: '1px solid #4b5563',
              color: '#e5e7eb',
              borderRadius: '999px',
              padding: '0.15rem 0.6rem',
              cursor: 'pointer'
            }}
          >
            Cerrar sesión
          </button>
        </p>
      </header>

      <main className="chat-layout">
        {/* Sidebar con historial */}
        <aside className="sidebar">
          <div className="sidebar-header">
            <div className="sidebar-title">Tus conversaciones</div>
            <button
              type="button"
              className="sidebar-new"
              onClick={handleNewConversation}
            >
              + Nueva
            </button>
          </div>

          <div className="sidebar-list">
            {conversations.length === 0 && (
              <div className="sidebar-empty">
                Aún no tienes conversaciones.
              </div>
            )}

            {conversations.map(conv => (
              // Cambiamos el contenedor a <div> para evitar button dentro de button
              <div
                key={conv.id}
                className={
                  'sidebar-item' +
                  (conv.id === conversationId ? ' active' : '')
                }
                onClick={() => handleSelectConversation(conv)}
                role="button"
                tabIndex={0}
              >
                <div className="sidebar-item-row">
                  <div className="sidebar-item-title">
                    {conv.title || 'Sin título'}
                  </div>
                  <button
                    type="button"
                    className="sidebar-item-delete"
                    onClick={(e) => {
                      e.stopPropagation(); // para que no haga select al borrar
                      handleDeleteConversation(conv.id);
                    }}
                    title="Eliminar conversación"
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Panel de chat */}
        <section className="chat-container">
          <div className="messages-list">
            {messages.map(msg => (
              <div
                key={msg.id}
                className={`message-bubble ${msg.sender === 'user' ? 'user' : 'bot'}`}
              >
                <div className="message-sender">
                  {msg.sender === 'user' ? 'Tú' : 'UJAT RegBot'}
                </div>
                <div className="message-text">{msg.text}</div>
              </div>
            ))}
          </div>

          {error && (
            <div className="error-box">
              <strong>Error:</strong> {error}
            </div>
          )}

          <div className="input-row">
            <textarea
              className="chat-input"
              placeholder="Escribe tu pregunta aquí..."
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={2}
            />
            <button
              className="send-button"
              onClick={handleSend}
              disabled={loading}
            >
              {loading ? 'Pensando...' : 'Enviar'}
            </button>
          </div>
        </section>
      </main>
    </>
  );
}

/* === Componente de LOGIN / REGISTRO === */

function AuthForm() {
  const [mode, setMode] = useState('login'); // 'login' o 'register'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (mode === 'login') {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        await createUserWithEmailAndPassword(auth, email, password);
      }
      // onAuthStateChanged en App manejará el cambio de usuario
    } catch (err) {
      console.error(err);
      let msg = 'Error de autenticación';
      if (err.code === 'auth/email-already-in-use') {
        msg = 'El correo ya está registrado.';
      } else if (err.code === 'auth/invalid-email') {
        msg = 'Correo no válido.';
      } else if (err.code === 'auth/weak-password') {
        msg = 'La contraseña debe tener al menos 6 caracteres.';
      } else if (err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password') {
        msg = 'Correo o contraseña incorrectos.';
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <header className="app-header">
        <h1>UJAT RegBot</h1>
        <p>Inicia sesión para usar el chatbot de la UJAT-DACYTI</p>
      </header>

      <main className="chat-layout">
        <section className="chat-container">
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div>
              <label style={{ fontSize: '0.85rem', display: 'block', marginBottom: '0.25rem' }}>
                Correo electrónico
              </label>
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
                style={{
                  width: '100%',
                  borderRadius: '0.5rem',
                  border: '1px solid #1f2937',
                  padding: '0.5rem 0.75rem',
                  background: '#020617',
                  color: '#e5e7eb'
                }}
              />
            </div>

            <div>
              <label style={{ fontSize: '0.85rem', display: 'block', marginBottom: '0.25rem' }}>
                Contraseña
              </label>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                required
                style={{
                  width: '100%',
                  borderRadius: '0.5rem',
                  border: '1px solid #1f2937',
                  padding: '0.5rem 0.75rem',
                  background: '#020617',
                  color: '#e5e7eb'
                }}
              />
            </div>

            {error && (
              <div className="error-box">
                <strong>Error:</strong> {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="send-button"
              style={{ alignSelf: 'flex-start', paddingInline: '1.5rem' }}
            >
              {loading
                ? (mode === 'login' ? 'Iniciando...' : 'Registrando...')
                : (mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta')}
            </button>

            <div style={{ fontSize: '0.8rem', marginTop: '0.5rem', color: '#9ca3af' }}>
              {mode === 'login' ? (
                <>
                  ¿No tienes cuenta?{' '}
                  <button
                    type="button"
                    onClick={() => setMode('register')}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#22c55e',
                      cursor: 'pointer'
                    }}
                  >
                    Regístrate aquí
                  </button>
                </>
              ) : (
                <>
                  ¿Ya tienes cuenta?{' '}
                  <button
                    type="button"
                    onClick={() => setMode('login')}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#22c55e',
                      cursor: 'pointer'
                    }}
                  >
                    Inicia sesión
                  </button>
                </>
              )}
            </div>
          </form>
        </section>
      </main>
    </>
  );
}

/* === App principal === */

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setAuthReady(true);

      if (firebaseUser) {
        // Crear/actualizar doc de usuario en Firestore
        const ensureUser = async () => {
          const userRef = doc(db, 'users', firebaseUser.uid);
          await setDoc(
            userRef,
            {
              email: firebaseUser.email,
              lastLoginAt: serverTimestamp()
            },
            { merge: true }
          );
        };

        ensureUser().catch(console.error);
        setUser(firebaseUser);
      } else {
        setUser(null);
      }
    });

    return () => unsub();
  }, []);

  if (!authReady) {
    return (
      <div className="app-container">
        <header className="app-header">
          <h1>UJAT RegBot</h1>
          <p>Cargando autenticación...</p>
        </header>
      </div>
    );
  }

  return (
    <div className="app-container">
      {user ? <Chat user={user} /> : <AuthForm />}
    </div>
  );
}

export default App;
