import { createRoot } from 'react-dom/client';

import App from './App.jsx';
import { I18nProvider } from './lib/i18n.jsx';
import './styles/fonts.css';
import './styles/theme.css';
import './styles/app.css';

/* Không bọc StrictMode: ở chế độ phát triển nó gọi mỗi hiệu ứng 2 lần,
   khiến trang bắn 2 request giống nhau và bảng bị nhấp nháy khi tự làm mới. */
createRoot(document.getElementById('root')).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
