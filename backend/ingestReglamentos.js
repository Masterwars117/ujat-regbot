// backend/ingestReglamentos.js
// Ingesta de PDFs de reglamentos UJAT-DACYTI en un File Search Store de Gemini

const fs = require('fs');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');
const dotenv = require('dotenv');

// Carga variables desde backend/api.env (mismo archivo que usa tu backend)
dotenv.config({
  path: path.join(__dirname, 'api.env'),
});

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error('❌ Falta GEMINI_API_KEY en api.env');
  process.exit(1);
}

// Cliente de Gemini
const ai = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
});

// Nombre “bonito” para el store
const STORE_DISPLAY_NAME = 'ujat-dacyti-reglamentos';

// Carpeta donde pondrás tus 28 PDFs
const REGLAMENTOS_DIR = path.join(__dirname, 'reglamentos_dacyti');

async function ensureDirectory() {
  if (!fs.existsSync(REGLAMENTOS_DIR)) {
    console.error(
      `❌ No existe la carpeta con los PDFs: ${REGLAMENTOS_DIR}\n` +
      '   Crea esa carpeta dentro de backend y coloca ahí tus reglamentos en PDF.'
    );
    process.exit(1);
  }
}

// Busca un File Search Store con ese displayName; si no existe, lo crea
async function ensureFileSearchStore() {
  console.log('🔎 Buscando File Search Store existente...');

  let existingStore = null;

  const storesPager = await ai.fileSearchStores.list();
  for await (const store of storesPager) {
    if (store.displayName === STORE_DISPLAY_NAME) {
      existingStore = store;
      break;
    }
  }

  if (existingStore) {
    console.log('✅ Store encontrado:', existingStore.name);
    return existingStore;
  }

  console.log('📦 No había store, creando uno nuevo...');
  const newStore = await ai.fileSearchStores.create({
    config: { displayName: STORE_DISPLAY_NAME },
  });

  console.log('✅ Store creado:', newStore.name);
  return newStore;
}

async function uploadPdfToStore(filePath, storeName) {
  const fileName = path.basename(filePath);
  console.log(`➡️ Subiendo e indexando: ${fileName}`);

  let operation = await ai.fileSearchStores.uploadToFileSearchStore({
    file: filePath,
    fileSearchStoreName: storeName,
    config: {
      displayName: fileName,
    },
  });

  // Poll de la operación hasta que termine
  while (!operation.done) {
    console.log('   ⏳ Procesando en Gemini (esperando 5s)...');
    await new Promise((resolve) => setTimeout(resolve, 5000));
    operation = await ai.operations.get({ operation });
  }

  console.log(`   ✅ Listo: ${fileName}`);
}

async function main() {
  console.log('🚀 Iniciando ingesta de reglamentos UJAT-DACyTI...');

  await ensureDirectory();

  const store = await ensureFileSearchStore();

  const allFiles = fs.readdirSync(REGLAMENTOS_DIR);
  const pdfFiles = allFiles.filter((f) => f.toLowerCase().endsWith('.pdf'));

  if (pdfFiles.length === 0) {
    console.error(
      `❌ No encontré PDFs en ${REGLAMENTOS_DIR}. ` +
      'Coloca tus archivos .pdf ahí y vuelve a ejecutar.'
    );
    process.exit(1);
  }

  console.log(`📚 Encontré ${pdfFiles.length} PDFs para subir.\n`);

  for (const pdf of pdfFiles) {
    const fullPath = path.join(REGLAMENTOS_DIR, pdf);
    await uploadPdfToStore(fullPath, store.name);
  }

  console.log('\n🎉 Ingesta terminada.');
  console.log('📌 Nombre de tu File Search Store (guárdalo):');
  console.log(`   ${store.name}`);
  console.log('\nCopia este valor en tu api.env como:');
  console.log('   FILE_SEARCH_STORE_NAME=' + store.name);
}

main().catch((err) => {
  console.error('❌ Error en la ingesta:', err);
  process.exit(1);
});

