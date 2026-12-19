import React from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import viVN from 'antd/locale/vi_VN';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={viVN}
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorPrimary: '#e2b451',
          colorBgBase: '#000000',
          colorBgContainer: '#161616',
          colorBgElevated: '#1c1c1a',
          colorBorder: '#2c2c29',
          colorText: '#e9e9e7',
          colorTextSecondary: '#8f8f8b',
          borderRadius: 6,
          fontFamily: '"Manrope", system-ui, -apple-system, "Segoe UI", sans-serif',
        },
        components: {
          Button: {
            primaryColor: '#241c05',
          },
          Tabs: {
            itemSelectedColor: '#e2b451',
            inkBarColor: '#e2b451',
          },
          Slider: {
            trackBg: '#e2b451',
            trackHoverBg: '#f0c869',
            handleColor: '#e2b451',
          },
        },
      }}
    >
      <App />
    </ConfigProvider>
  </React.StrictMode>,
);
