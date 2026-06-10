const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const express = require('express');
const { WebSocketServer } = require('ws');
const selfsigned = require('selfsigned');
const QRCode = require('qrcode');

// Configuration
const PORT = 3000;
const CERTS_DIR = path.join(__dirname, 'certs');
const KEY_PATH = path.join(CERTS_DIR, 'key.pem');
const CERT_PATH = path.join(CERTS_DIR, 'cert.pem');

// 1. Ensure SSL Certificates Exist (Self-Signed)
function ensureCertificates() {
  if (!fs.existsSync(CERTS_DIR)) {
    fs.mkdirSync(CERTS_DIR);
  }

  if (!fs.existsSync(KEY_PATH) || !fs.existsSync(CERT_PATH)) {
    console.log('Generating self-signed SSL/TLS certificates for Secure Context (HTTPS)...');
    
    // Define attributes for the certificate
    const attrs = [
      { name: 'commonName', value: 'AetherCast' },
      { name: 'countryName', value: 'US' },
      { name: 'stateOrProvinceName', value: 'Local' },
      { name: 'localityName', value: 'Local' },
      { name: 'organizationName', value: 'AetherCast' }
    ];
    
    // Define IP addresses and domains for Subject Alternative Name (SAN)
    const altNames = ['localhost', '127.0.0.1'];
    const interfaces = os.networkInterfaces();
    for (const devName in interfaces) {
      const iface = interfaces[devName];
      for (let i = 0; i < iface.length; i++) {
        const alias = iface[i];
        if (alias.family === 'IPv4') {
          altNames.push(alias.address);
        }
      }
    }

    const pems = selfsigned.generate(attrs, {
      keySize: 2048,
      days: 36500, // Valid for ~100 years
      algorithm: 'sha256',
      extensions: [{
        name: 'subjectAltName',
        altNames: altNames.map(name => {
          const isIp = /^[0-9.]+$/.test(name);
          return isIp ? { type: 7, value: name } : { type: 2, value: name };
        })
      }]
    });

    fs.writeFileSync(KEY_PATH, pems.private);
    fs.writeFileSync(CERT_PATH, pems.cert);
    console.log('SSL/TLS certificates generated successfully.');
  }
}

ensureCertificates();

// Load SSL certificates
const options = {
  key: fs.readFileSync(KEY_PATH),
  cert: fs.readFileSync(CERT_PATH)
};

// 2. Initialize Express & Static Serving
const app = express();
app.use(express.static(path.join(__dirname, 'public')));

// Detect Local IP Addresses
function getLocalIpAddresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  for (const devName in interfaces) {
    const iface = interfaces[devName];
    for (let i = 0; i < iface.length; i++) {
      const alias = iface[i];
      if (alias.family === 'IPv4' && !alias.internal) {
        addresses.push(alias.address);
      }
    }
  }
  return addresses;
}

// 3. API Endpoints
// Endpoint to return available network addresses for connection
app.get('/api/config', (req, res) => {
  const localIps = getLocalIpAddresses();
  const urls = [
    `https://localhost:${PORT}`,
    ...localIps.map(ip => `https://${ip}:${PORT}`)
  ];
  res.json({ urls, port: PORT });
});

// Endpoint to generate QR code SVG
app.get('/api/qr', async (req, res) => {
  const text = req.query.text;
  if (!text) {
    return res.status(400).send('Missing text parameter');
  }
  try {
    const svgString = await QRCode.toString(text, { type: 'svg', margin: 2 });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.send(svgString);
  } catch (err) {
    res.status(500).send('Error generating QR code');
  }
});

// 4. Create HTTPS server
const server = https.createServer(options, app);

// 5. Initialize WebSocket Server
const wss = new WebSocketServer({ server });
let clientCount = 0;

wss.on('connection', (ws) => {
  clientCount++;
  console.log(`[WebSocket] Client connected. Total connected: ${clientCount}`);
  
  // Broadcast updated peer count
  broadcast({ type: 'peer-count', count: clientCount });

  ws.on('message', (message) => {
    try {
      const parsedData = JSON.parse(message);
      
      // Handle ping directly for latency measurement
      if (parsedData.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: parsedData.timestamp }));
        return;
      }
      
      // Relay signaling messages to other clients
      wss.clients.forEach((client) => {
        if (client !== ws && client.readyState === ws.OPEN) {
          client.send(JSON.stringify(parsedData));
        }
      });
    } catch (err) {
      console.error('[WebSocket] Error parsing message:', err);
    }
  });

  ws.on('close', () => {
    clientCount--;
    console.log(`[WebSocket] Client disconnected. Total connected: ${clientCount}`);
    broadcast({ type: 'peer-count', count: clientCount });
  });

  ws.on('error', (err) => {
    console.error('[WebSocket] Socket error:', err);
  });
});

// Broadcast helper
function broadcast(data) {
  const message = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === client.OPEN) {
      client.send(message);
    }
  });
}

// 6. Start the server
server.listen(PORT, async () => {
  const localIps = getLocalIpAddresses();
  const primaryIp = localIps[0] || 'localhost';
  const primaryUrl = `https://${primaryIp}:${PORT}`;

  console.clear();
  console.log(`
┌────────────────────────────────────────────────────────┐
│                                                        │
│   ✦ AetherCast: Accessible Screen Mirroring Server ✦   │
│   Status: Running (Offline Local Network)             │
│                                                        │
└────────────────────────────────────────────────────────┘
`);
  
  console.log('Available connection URLs (Secure Context):');
  console.log(`  - Local PC:   https://localhost:${PORT}`);
  localIps.forEach(ip => {
    console.log(`  - Local Wi-Fi: https://${ip}:${PORT}`);
  });
  console.log('\nScan this QR Code with your mobile phone to connect instantly:');

  try {
    // Generate and output QR code directly in the terminal
    QRCode.toString(primaryUrl, { type: 'terminal', small: true }, (err, url) => {
      if (err) throw err;
      console.log(url);
    });
  } catch (err) {
    console.log(`(Failed to print QR code in terminal, connect via: ${primaryUrl})`);
  }
  
  console.log('\n────────────────────────────────────────────────────────');
  console.log('Press Ctrl+C to stop the server.');
  console.log('────────────────────────────────────────────────────────\n');
});
