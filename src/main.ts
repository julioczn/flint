import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { init } from './lib/store'

init().catch((e) => console.error(e)).finally(() => createApp(App).mount('#app'))
