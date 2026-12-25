#!/usr/bin/env node
'use strict';
// Записывает адрес launcher.json в настройки сборки, если там пусто.
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'resources', 'launcher.config.json');
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
const url = process.argv[2];
if (config.manifestUrls.length) console.log('Адрес уже указан:', config.manifestUrls.join(', '));
else if (!/^https:\/\//.test(url || '')) { console.error('Нужна ссылка https'); process.exit(1); }
else {
  config.manifestUrls = [url];
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  console.log('Адрес записан:', url);
}
