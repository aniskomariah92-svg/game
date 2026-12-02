// Server Multiplayer HTTP + WebSocket untuk Strike Zarrel
// Menjalankan halaman game HTML sekaligus WebSocket (ws/wss) di satu port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;

function findGameHtmlFile(requestedPath = '/') {
    if (requestedPath === '/dev' || requestedPath === '/developer') {
        const devCandidates = ['untuk developer.html', 'developer.html', 'index.html'];
        for (const file of devCandidates) {
            const fullPath = path.join(__dirname, file);
            if (fs.existsSync(fullPath)) return fullPath;
        }
    }

    const candidates = ['untuk pemain.html', 'index.html', 'strike_zarrel_game.html', 'untuk developer.html'];
    for (const file of candidates) {
        const fullPath = path.join(__dirname, file);
        if (fs.existsSync(fullPath)) {
            return fullPath;
        }
    }
    return null;
}

const server = http.createServer((req, res) => {
    try {
        const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);

        if (cleanUrl === '/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, service: 'Strike Zarrel Multiplayer Server' }));
            return;
        }

        if (cleanUrl === '/' || cleanUrl === '/pemain' || cleanUrl === '/dev' || cleanUrl === '/developer' || cleanUrl === '/index.html' || cleanUrl === '/game') {
            const htmlPath = findGameHtmlFile(cleanUrl);
            if (htmlPath) {
                const htmlContent = fs.readFileSync(htmlPath, 'utf8');
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(htmlContent);
                return;
            }
        }

        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Strike Zarrel Multiplayer Server berjalan. Buka http://localhost:8080 (Pemain) atau http://localhost:8080/dev (Developer).');
    } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
    }
});

const wss = new WebSocketServer({ server });

// Menyimpan room berdasarkan mode: Map<roomKey, Map<clientId, playerState>>
const rooms = new Map();
let nextPlayerId = 1;

function getRoom(roomKey) {
    if (!rooms.has(roomKey)) {
        rooms.set(roomKey, new Map());
    }
    return rooms.get(roomKey);
}

function broadcastToRoom(roomKey, payload, excludeClientId = null) {
    const room = rooms.get(roomKey);
    if (!room) return;

    const message = JSON.stringify(payload);
    for (const [clientId, entry] of room.entries()) {
        if (excludeClientId && clientId === excludeClientId) continue;
        if (entry.ws && entry.ws.readyState === entry.ws.OPEN) {
            try {
                entry.ws.send(message);
            } catch (err) {
                console.error('Gagal mengirim pesan ke client:', clientId, err);
            }
        }
    }
}

function removeFromRoom(clientId, roomKey) {
    if (!roomKey || !rooms.has(roomKey)) return;
    const room = rooms.get(roomKey);
    if (!room.has(clientId)) return;

    room.delete(clientId);
    broadcastToRoom(roomKey, {
        type: 'player_left',
        id: clientId
    });

    if (room.size === 0) {
        rooms.delete(roomKey);
    }
}

wss.on('connection', (ws) => {
    const clientId = `p_${nextPlayerId++}`;
    let currentRoomKey = null;

    try {
        ws.send(JSON.stringify({
            type: 'welcome',
            id: clientId
        }));
    } catch (err) {}

    ws.on('message', (rawData) => {
        let data = null;
        try {
            data = JSON.parse(String(rawData));
        } catch (err) {
            return;
        }

        if (!data || typeof data.type !== 'string') return;

        if (data.type === 'join') {
            if (currentRoomKey) {
                removeFromRoom(clientId, currentRoomKey);
            }

            const mode = typeof data.mode === 'string' ? data.mode : 'BR';
            const roomName = typeof data.room === 'string' && data.room.trim()
                ? data.room.trim().slice(0, 24)
                : 'default';
            currentRoomKey = `${mode}:${roomName}`;

            const room = getRoom(currentRoomKey);
            const playerState = {
                id: clientId,
                name: typeof data.name === 'string' && data.name.trim()
                    ? data.name.trim().slice(0, 16)
                    : `Player_${clientId.replace('p_', '')}`,
                x: Number(data.x) || 0,
                y: Number(data.y) || 1.7,
                z: Number(data.z) || 24,
                yaw: Number(data.yaw) || 0,
                hp: 100,
                ws
            };

            room.set(clientId, playerState);

            const existingPlayers = [];
            for (const [otherId, p] of room.entries()) {
                if (otherId === clientId) continue;
                existingPlayers.push({
                    id: p.id,
                    name: p.name,
                    x: p.x,
                    y: p.y,
                    z: p.z,
                    yaw: p.yaw,
                    hp: p.hp
                });
            }

            try {
                ws.send(JSON.stringify({
                    type: 'room_joined',
                    clientId,
                    room: currentRoomKey,
                    players: existingPlayers
                }));
            } catch (err) {}

            broadcastToRoom(currentRoomKey, {
                type: 'player_joined',
                player: {
                    id: playerState.id,
                    name: playerState.name,
                    x: playerState.x,
                    y: playerState.y,
                    z: playerState.z,
                    yaw: playerState.yaw,
                    hp: playerState.hp
                }
            }, clientId);
        } else if (data.type === 'state') {
            if (!currentRoomKey || !rooms.has(currentRoomKey)) return;
            const room = rooms.get(currentRoomKey);
            const entry = room.get(clientId);
            if (!entry) return;

            entry.x = Number(data.x) || entry.x;
            entry.y = Number(data.y) || entry.y;
            entry.z = Number(data.z) || entry.z;
            entry.yaw = Number(data.yaw) || entry.yaw;
            entry.hp = typeof data.hp === 'number' ? Math.max(0, Math.min(100, data.hp)) : entry.hp;

            broadcastToRoom(currentRoomKey, {
                type: 'player_state',
                id: clientId,
                x: entry.x,
                y: entry.y,
                z: entry.z,
                yaw: entry.yaw,
                hp: entry.hp,
                sliding: Boolean(data.sliding)
            }, clientId);
        } else if (data.type === 'shoot') {
            if (!currentRoomKey) return;
            broadcastToRoom(currentRoomKey, {
                type: 'player_shoot',
                id: clientId,
                weaponId: data.weaponId || 'AK47',
                start: data.start || null,
                end: data.end || null,
                tracerHex: data.tracerHex || 0xfbbf24
            }, clientId);
        } else if (data.type === 'hit') {
            if (!currentRoomKey || !rooms.has(currentRoomKey)) return;
            const room = rooms.get(currentRoomKey);
            const targetId = data.targetId;
            const amount = Math.max(1, Math.min(150, Number(data.damage) || 20));
            const targetEntry = room.get(targetId);

            if (targetEntry) {
                targetEntry.hp = Math.max(0, targetEntry.hp - amount);
                broadcastToRoom(currentRoomKey, {
                    type: 'player_damaged',
                    attackerId: clientId,
                    targetId,
                    damage: amount,
                    hp: targetEntry.hp
                });
            }
        }
    });

    ws.on('close', () => {
        if (currentRoomKey) {
            removeFromRoom(clientId, currentRoomKey);
        }
    });

    ws.on('error', () => {
        if (currentRoomKey) {
            removeFromRoom(clientId, currentRoomKey);
        }
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`Strike Zarrel Server aktif! Buka di browser: http://localhost:${PORT}`);
});