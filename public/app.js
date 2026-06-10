// AetherCast Client-side Application Logic

// DOM Elements
const connStatusText = document.getElementById('status-text');
const connStatusDot = document.getElementById('status-dot');
const helpToggle = document.getElementById('help-toggle');
const helpContent = document.getElementById('help-content');
const addressList = document.getElementById('address-list');
const qrPlaceholder = document.getElementById('qr-code-placeholder');
const radioReceiver = document.getElementById('mode-receiver');
const radioSender = document.getElementById('mode-sender');
const senderControls = document.getElementById('sender-controls');
const receiverControls = document.getElementById('receiver-controls');
const btnShareScreen = document.getElementById('btn-share-screen');
const btnShareCamera = document.getElementById('btn-share-camera');
const selectQuality = document.getElementById('select-quality');
const checkAudio = document.getElementById('check-audio');
const peerCountVal = document.getElementById('peer-count');
const networkLatencyVal = document.getElementById('network-latency');
const videoWrapper = document.getElementById('video-wrapper');
const remoteVideo = document.getElementById('remote-video');
const fallbackCanvas = document.getElementById('fallback-canvas');
const viewportPlaceholder = document.getElementById('viewport-placeholder');
const placeholderMessage = document.getElementById('placeholder-message');
const viewportControls = document.getElementById('viewport-controls');
const btnFullscreen = document.getElementById('btn-fullscreen');
const btnAudioToggle = document.getElementById('btn-audio-toggle');
const srAnnouncer = document.getElementById('sr-announcer');

// State Variables
let socket = null;
let peerConnection = null;
let localStream = null;
let currentMode = 'receiver'; // 'receiver' or 'sender'
let isAudioMuted = false;
let fallbackInterval = null;
let lastPingTime = 0;
let latencyInterval = null;

// WebRTC Configuration
// Using standard STUN servers for local fallback, though we are offline-first
const rtcConfig = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19002' },
    { urls: 'stun:stun1.l.google.com:19002' }
  ]
};

// 1. Accessibility: Screen Reader Announcer Helper
function announce(message, priority = 'polite') {
  srAnnouncer.innerText = '';
  setTimeout(() => {
    srAnnouncer.innerText = message;
  }, 100);
}

// 2. Initialize App Configurations & QR Code
async function initConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    
    // Render address lists
    addressList.innerHTML = '';
    
    // Find the IP URL to generate QR Code
    let targetUrl = '';
    data.urls.forEach(url => {
      const li = document.createElement('li');
      
      const textSpan = document.createElement('span');
      textSpan.textContent = url;
      li.appendChild(textSpan);

      const copyBtn = document.createElement('button');
      copyBtn.textContent = 'Copy';
      copyBtn.className = 'btn btn-secondary';
      copyBtn.style.padding = '0.25rem 0.5rem';
      copyBtn.style.width = 'auto';
      copyBtn.style.fontSize = '0.8rem';
      copyBtn.setAttribute('aria-label', `Copy address ${url}`);
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(url);
        announce('Address copied to clipboard');
        copyBtn.textContent = 'Copied!';
        setTimeout(() => copyBtn.textContent = 'Copy', 2000);
      });
      li.appendChild(copyBtn);
      
      addressList.appendChild(li);

      // Prefer IPv4 URL for mobile scanning
      if (url.includes('192.168.') || (url.includes('10.') && !targetUrl)) {
        targetUrl = url;
      }
    });

    if (!targetUrl && data.urls.length > 1) {
      targetUrl = data.urls[1]; // Use first non-localhost URL if available
    } else if (!targetUrl) {
      targetUrl = data.urls[0]; // Fallback to localhost
    }

    // Load QR Code SVG
    qrPlaceholder.innerHTML = '';
    const qrImg = document.createElement('img');
    qrImg.src = `/api/qr?text=${encodeURIComponent(targetUrl)}`;
    qrImg.alt = `QR Code pointing to ${targetUrl}`;
    qrImg.style.width = '100%';
    qrImg.style.height = '100%';
    qrPlaceholder.appendChild(qrImg);

  } catch (err) {
    console.error('Failed to load server configurations:', err);
    addressList.innerHTML = '<li>Error loading connection details. Server may be offline.</li>';
  }
}

// 3. Connect to WebSocket signaling server
function connectWebSocket() {
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProtocol}//${window.location.host}`;
  
  socket = new WebSocket(wsUrl);

  socket.onopen = () => {
    console.log('[WS] Connected to signaling server');
    connStatusDot.className = 'status-dot online';
    connStatusText.textContent = 'Connected Offline';
    announce('Connected to AetherCast signaling server');
    
    // Start ping/latency measurement
    startLatencyCheck();
  };

  socket.onclose = () => {
    console.warn('[WS] Disconnected from server');
    connStatusDot.className = 'status-dot offline';
    connStatusText.textContent = 'Server Offline';
    announce('Connection to AetherCast signaling server lost');
    stopLatencyCheck();
    
    // Reconnect in 3 seconds
    setTimeout(connectWebSocket, 3000);
  };

  socket.onmessage = async (event) => {
    const data = JSON.parse(event.data);
    
    if (data.type === 'peer-count') {
      peerCountVal.textContent = data.count;
      return;
    }

    if (data.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong', timestamp: data.timestamp }));
      return;
    }

    if (data.type === 'pong') {
      handlePong(data);
      return;
    }

    if (data.type === 'latency-report') {
      networkLatencyVal.textContent = `${data.latency} ms`;
      return;
    }

    // Only process mirroring signals if we are in the correct modes
    if (currentMode === 'receiver') {
      handleReceiverSignal(data);
    } else if (currentMode === 'sender') {
      handleSenderSignal(data);
    }
  };

  socket.onerror = (err) => {
    console.error('[WS] Socket error:', err);
  };
}

// Latency Checker
function startLatencyCheck() {
  latencyInterval = setInterval(() => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      lastPingTime = Date.now();
      socket.send(JSON.stringify({ type: 'ping', timestamp: lastPingTime }));
    }
  }, 5000);
}

function stopLatencyCheck() {
  if (latencyInterval) clearInterval(latencyInterval);
}

// Handle Pong Response
function handlePong(data) {
  if (data.timestamp === lastPingTime) {
    const latency = Date.now() - lastPingTime;
    networkLatencyVal.textContent = `${latency} ms`;
  }
}

// 4. Role Toggle Logic (Broadcaster vs. Receiver)
function setupRoleToggle() {
  const handleModeChange = (mode) => {
    currentMode = mode;
    stopAllCasting();
    closePeerConnection();

    if (mode === 'sender') {
      senderControls.hidden = false;
      receiverControls.hidden = true;
      placeholderMessage.textContent = 'Broadcaster Active';
      viewportPlaceholder.style.display = 'flex';
      announce('Switched to Broadcaster mode. You can now share your screen or camera.');
    } else {
      senderControls.hidden = true;
      receiverControls.hidden = false;
      placeholderMessage.textContent = 'No active broadcast stream';
      viewportPlaceholder.style.display = 'flex';
      remoteVideo.style.display = 'none';
      fallbackCanvas.hidden = true;
      viewportControls.hidden = true;
      announce('Switched to Receiver mode. Waiting for incoming stream.');
    }
  };

  radioReceiver.addEventListener('change', () => handleModeChange('receiver'));
  radioSender.addEventListener('change', () => handleModeChange('sender'));
}

// 5. Broadcaster Mode Logic
btnShareScreen.addEventListener('click', () => startCapture('screen'));
btnShareCamera.addEventListener('click', () => startCapture('camera'));

async function startCapture(type) {
  stopAllCasting();
  announce(`Starting ${type} capture...`);
  
  const quality = selectQuality.value;
  const audioEnabled = checkAudio.checked;
  
  // Custom constraints based on quality settings
  let width = 1280, height = 720, frameRate = 30;
  if (quality === 'high') {
    width = 1920; height = 1080; frameRate = 60;
  } else if (quality === 'low') {
    width = 854; height = 480; frameRate = 15;
  }

  const mediaConstraints = {
    video: { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: frameRate } },
    audio: audioEnabled
  };

  try {
    if (type === 'screen') {
      localStream = await navigator.mediaDevices.getDisplayMedia(mediaConstraints);
    } else {
      localStream = await navigator.mediaDevices.getUserMedia(mediaConstraints);
    }

    // Attach stream to video tag to preview (optional, we hide placeholder on sender too)
    remoteVideo.srcObject = localStream;
    remoteVideo.style.display = 'block';
    viewportPlaceholder.style.display = 'none';
    viewportControls.hidden = false;
    
    // Display client role banner
    placeholderMessage.textContent = 'Broadcasting Screen...';

    // Broadcast setup to receivers
    announce('Media capture started. Connecting to peers...');
    
    // Send standard WebRTC offer
    await setupBroadcasterPeer();

    // Setup tracks cleanup listener
    localStream.getVideoTracks()[0].onended = () => {
      stopAllCasting();
      announce('Mirroring stopped by user');
    };

  } catch (err) {
    console.error('Failed to capture stream:', err);
    announce(`Failed to capture: ${err.message}. Ensure permissions are granted.`, 'assertive');
    
    // Fallback: If WebRTC getDisplayMedia fails (like on Android Chrome), offer camera fallback or local upload
    if (type === 'screen' && err.name === 'TypeError') {
      announce('Screen mirroring is not supported on this browser. Try casting your camera instead.');
    }
  }
}

// Broadcaster WebRTC Connection Setup
async function setupBroadcasterPeer() {
  closePeerConnection();

  peerConnection = new RTCPeerConnection(rtcConfig);

  // Add captured tracks to peer connection
  localStream.getTracks().forEach(track => {
    peerConnection.addTrack(track, localStream);
  });

  peerConnection.onicecandidate = (event) => {
    if (event.candidate && socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        type: 'ice-candidate',
        candidate: event.candidate
      }));
    }
  };

  // Create offer
  try {
    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    
    socket.send(JSON.stringify({
      type: 'offer',
      sdp: offer
    }));
  } catch (err) {
    console.error('[WebRTC] Error creating offer, starting WebSocket fallback:', err);
    // If WebRTC fails, initiate WebSocket Frame-by-Frame Fallback
    startWebSocketFallback();
  }
}

// WebSocket Frame-by-Frame Fallback Stream (MJPEG style)
// Used when P2P connection fails or isn't supported.
function startWebSocketFallback() {
  announce('WebRTC failed. Starting fallback WebSocket streaming...', 'assertive');
  
  const hiddenCanvas = document.createElement('canvas');
  const ctx = hiddenCanvas.getContext('2d');
  const hiddenVideo = document.createElement('video');
  hiddenVideo.srcObject = localStream;
  hiddenVideo.muted = true;
  hiddenVideo.play();

  // Settings
  let quality = selectQuality.value;
  let fps = 15;
  let scale = 0.6; // Scale down for bandwidth savings
  if (quality === 'low') { fps = 10; scale = 0.4; }
  else if (quality === 'high') { fps = 25; scale = 0.8; }

  fallbackInterval = setInterval(() => {
    if (!localStream || localStream.getVideoTracks().length === 0) {
      clearInterval(fallbackInterval);
      return;
    }

    if (hiddenVideo.readyState === hiddenVideo.HAVE_ENOUGH_DATA) {
      hiddenCanvas.width = hiddenVideo.videoWidth * scale;
      hiddenCanvas.height = hiddenVideo.videoHeight * scale;
      ctx.drawImage(hiddenVideo, 0, 0, hiddenCanvas.width, hiddenCanvas.height);
      
      // Compress to JPEG
      const dataUrl = hiddenCanvas.toDataURL('image/jpeg', 0.6);
      
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'fallback-frame',
          frame: dataUrl
        }));
      }
    }
  }, 1000 / fps);
}

function stopAllCasting() {
  if (fallbackInterval) {
    clearInterval(fallbackInterval);
    fallbackInterval = null;
  }

  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  
  remoteVideo.srcObject = null;
  remoteVideo.style.display = 'none';
  fallbackCanvas.hidden = true;
  viewportPlaceholder.style.display = 'flex';
  viewportControls.hidden = true;
}

// 6. Receiver Mode Logic
async function handleReceiverSignal(data) {
  if (data.type === 'offer') {
    announce('Incoming screen mirror stream detected. Connecting...');
    closePeerConnection();

    peerConnection = new RTCPeerConnection(rtcConfig);
    
    // Handle remote track
    peerConnection.ontrack = (event) => {
      console.log('[WebRTC] Track received');
      remoteVideo.srcObject = event.streams[0];
      remoteVideo.style.display = 'block';
      fallbackCanvas.hidden = true;
      viewportPlaceholder.style.display = 'none';
      viewportControls.hidden = false;
      announce('Screen mirroring is now active');
    };

    peerConnection.onicecandidate = (event) => {
      if (event.candidate && socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'ice-candidate',
          candidate: event.candidate
        }));
      }
    };

    try {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);

      socket.send(JSON.stringify({
        type: 'answer',
        sdp: answer
      }));
    } catch (err) {
      console.error('[WebRTC] Error handling offer:', err);
    }
  }

  else if (data.type === 'ice-candidate' && peerConnection) {
    try {
      await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
    } catch (err) {
      console.error('[WebRTC] Error adding ICE candidate:', err);
    }
  }

  else if (data.type === 'fallback-frame') {
    // Render frame on canvas (fallback mode)
    if (viewportPlaceholder.style.display !== 'none') {
      viewportPlaceholder.style.display = 'none';
      remoteVideo.style.display = 'none';
      fallbackCanvas.hidden = false;
      viewportControls.hidden = false;
      announce('Screen mirroring active (fallback mode)');
    }

    const img = new Image();
    img.onload = () => {
      fallbackCanvas.width = img.width;
      fallbackCanvas.height = img.height;
      const ctx = fallbackCanvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
    };
    img.src = data.frame;
  }
}

// 7. Broadcaster Signal Handler
function handleSenderSignal(data) {
  if (data.type === 'answer' && peerConnection) {
    peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp))
      .then(() => console.log('[WebRTC] Answer set successfully'))
      .catch(err => console.error('[WebRTC] Error setting answer:', err));
  }
  else if (data.type === 'ice-candidate' && peerConnection) {
    peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate))
      .catch(err => console.error('[WebRTC] Error adding candidate:', err));
  }
}

// Close Peer Connections
function closePeerConnection() {
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
}

// 8. Accessibility: Collapsible Help Accordion
helpToggle.addEventListener('click', () => {
  const isExpanded = helpToggle.getAttribute('aria-expanded') === 'true';
  helpToggle.setAttribute('aria-expanded', !isExpanded);
  helpContent.hidden = isExpanded;
  announce(isExpanded ? 'Help section collapsed' : 'Help section expanded');
});

// 9. Floating Viewport Controls
btnAudioToggle.addEventListener('click', () => {
  isAudioMuted = !isAudioMuted;
  remoteVideo.muted = isAudioMuted;
  btnAudioToggle.setAttribute('aria-label', isAudioMuted ? 'Unmute sound' : 'Mute sound');
  document.getElementById('audio-icon').textContent = isAudioMuted ? '🔇' : '🔊';
  announce(isAudioMuted ? 'Volume muted' : 'Volume unmuted');
});

btnFullscreen.addEventListener('click', toggleFullscreen);

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    videoWrapper.requestFullscreen()
      .then(() => {
        btnFullscreen.setAttribute('aria-label', 'Exit fullscreen');
        document.getElementById('fullscreen-icon').textContent = '🗗';
        announce('Entered fullscreen mode');
      })
      .catch(err => {
        console.error('Fullscreen error:', err);
      });
  } else {
    document.exitFullscreen();
  }
}

// Track fullscreen change to reset button label
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) {
    btnFullscreen.setAttribute('aria-label', 'Enter fullscreen');
    document.getElementById('fullscreen-icon').textContent = '⛶';
    announce('Exited fullscreen mode');
  }
});

// Keyboard access for Video Element
videoWrapper.addEventListener('keydown', (e) => {
  if (e.key === 'f' || e.key === 'F') {
    toggleFullscreen();
  } else if (e.key === 'm' || e.key === 'M') {
    btnAudioToggle.click();
  } else if (e.key === 'Escape' && document.fullscreenElement) {
    document.exitFullscreen();
  }
});

// 10. Start App
window.addEventListener('DOMContentLoaded', () => {
  initConfig();
  connectWebSocket();
  setupRoleToggle();
  setupUserManual();
});

// 11. User Manual Accessible Logic
function setupUserManual() {
  const btnOpenManual = document.getElementById('btn-open-manual');
  const btnCloseManual = document.getElementById('btn-close-manual');
  const manualDialog = document.getElementById('manual-dialog');
  const tabs = document.querySelectorAll('[role="tab"]');
  const panels = document.querySelectorAll('[role="tabpanel"]');

  if (btnOpenManual && manualDialog) {
    btnOpenManual.addEventListener('click', () => {
      manualDialog.showModal();
      announce('User manual opened');
      // Set focus to the active tab on open
      const activeTab = document.querySelector('[role="tab"][aria-selected="true"]');
      if (activeTab) activeTab.focus();
    });
  }

  if (btnCloseManual && manualDialog) {
    btnCloseManual.addEventListener('click', () => {
      manualDialog.close();
      announce('User manual closed');
    });
  }

  // Close dialog on clicking outside it (backdrop click)
  if (manualDialog) {
    manualDialog.addEventListener('click', (e) => {
      const rect = manualDialog.getBoundingClientRect();
      const isInDialog = (rect.top <= e.clientY && e.clientY <= rect.top + rect.height
        && rect.left <= e.clientX && e.clientX <= rect.left + rect.width);
      if (!isInDialog) {
        manualDialog.close();
        announce('User manual closed');
      }
    });
  }

  // Tab switching and keyboard navigation
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      switchTab(tab);
    });

    tab.addEventListener('keydown', (e) => {
      const tabsArray = Array.from(tabs);
      const index = tabsArray.indexOf(tab);
      let newIndex = index;

      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        newIndex = (index + 1) % tabsArray.length;
        e.preventDefault();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        newIndex = (index - 1 + tabsArray.length) % tabsArray.length;
        e.preventDefault();
      } else if (e.key === 'Home') {
        newIndex = 0;
        e.preventDefault();
      } else if (e.key === 'End') {
        newIndex = tabsArray.length - 1;
        e.preventDefault();
      }

      if (newIndex !== index) {
        tabsArray[newIndex].focus();
        switchTab(tabsArray[newIndex]);
      }
    });
  });

  function switchTab(targetTab) {
    // Set all tabs to inactive
    tabs.forEach(t => {
      t.setAttribute('aria-selected', 'false');
      t.setAttribute('tabindex', '-1');
    });

    // Set target tab to active
    targetTab.setAttribute('aria-selected', 'true');
    targetTab.removeAttribute('tabindex');

    // Hide all panels
    panels.forEach(p => p.hidden = true);

    // Show target panel
    const panelId = targetTab.getAttribute('aria-controls');
    const targetPanel = document.getElementById(panelId);
    if (targetPanel) {
      targetPanel.hidden = false;
      announce(`${targetTab.innerText.trim()} section active`);
    }
  }
}

