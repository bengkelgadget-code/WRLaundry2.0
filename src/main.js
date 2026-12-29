import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import '@fontsource/plus-jakarta-sans/latin-600.css';
import '@fontsource/plus-jakarta-sans/latin-700.css';
import '@fontsource/plus-jakarta-sans/latin-800.css';
import './style.css';
import '@phosphor-icons/web/bold';
import '@phosphor-icons/web/fill';
import '@phosphor-icons/web/duotone';

// Terapkan tema tersimpan sinkron SEBELUM paint pertama agar tidak berkedip
try {
  const savedTheme = localStorage.getItem('waroenk_theme');
  document.documentElement.setAttribute('data-theme', savedTheme === 'kasirlaris' ? 'kasirlaris' : 'tosca');
} catch (_) {
  document.documentElement.setAttribute('data-theme', 'tosca');
}

const app = createApp(App);

app.use(createPinia());
app.use(router);

app.mount('#app');
