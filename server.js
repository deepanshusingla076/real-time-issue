const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const url = require('url');
const WebSocket = require('ws');

const DATA_FILE = path.join(__dirname, 'issues.json');
const PORT = process.env.PORT || 9999;

if (!fs.existsSync(DATA_FILE)) {
  fs.writeFileSync(DATA_FILE, JSON.stringify({ nextId: 1, issues: [] }, null, 2));
}

function readData() {
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  return JSON.parse(raw);
}

function writeData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  gitCommitFile('issues.json', data.lastCommitMsg || 'Update issues');
}

function gitCommitFile(filename, message) {
  const safeMsg = String(message).replace(/["`]/g, "'").replace(/\n/g, ' ');
  exec(`git add "${filename}" && git commit -m "${safeMsg}"`, (err) => {
    if (err) console.warn('git commit failed:', err.message);
    else console.log('git commit:', safeMsg);
  });
}

const server = http.createServer(requestHandler);
const wss = new WebSocket.Server({ server });

function broadcastJSON(obj) {
  const msg = JSON.stringify(obj);
  wss.clients.forEach((c) => {
    if (c.readyState === WebSocket.OPEN) c.send(msg);
  });
}

function requestHandler(req, res) {
  const parsed = url.parse(req.url, true);
  const method = req.method;

  if (method === 'GET' && (parsed.pathname === '/' || parsed.pathname === '/index.html')) {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }

  if (method === 'GET' && parsed.pathname === '/issues') {
    const data = readData();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data.issues));
    return;
  }

  if ((method === 'POST' || method === 'PUT') && parsed.pathname.startsWith('/issues')) {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        const payload = body ? JSON.parse(body) : {};
        handleIssueAction(parsed.pathname, method, payload, res);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

function handleIssueAction(pathname, method, payload, res) {
  const parts = pathname.split('/').filter(Boolean);
  const data = readData();

  if (method === 'POST' && parts.length === 1) {
    const { title, description, createdBy } = payload;
    if (!title || !createdBy) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'title and createdBy required' }));
      return;
    }

    const id = data.nextId++;
    const issue = {
      id,
      title,
      description: description || '',
      status: 'Open',
      createdBy,
      comments: [],
      createdAt: new Date().toISOString(),
    };
    data.issues.push(issue);
    data.lastCommitMsg = `Issue #${id} created by ${createdBy}: ${title}`;
    writeData(data);
    broadcastJSON({ type: 'issue_created', issue });
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(issue));
    return;
  }

  if ((method === 'PUT' || method === 'POST') && parts.length >= 2) {
    const id = parseInt(parts[1]);
    const issue = data.issues.find((i) => i.id === id);
    if (!issue) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Issue not found' }));
      return;
    }

    if (method === 'POST' && parts[2] === 'comment') {
      const { author, text } = payload;
      if (!author || !text) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'author and text required' }));
        return;
      }
      const comment = { author, text, at: new Date().toISOString() };
      issue.comments.push(comment);
      data.lastCommitMsg = `Issue #${id} commented by ${author}`;
      writeData(data);
      broadcastJSON({ type: 'issue_commented', id, comment });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(comment));
      return;
    }

    if (method === 'PUT' && parts.length === 2) {
      const allowed = ['title', 'description', 'status'];
      let changed = [];
      allowed.forEach((k) => {
        if (payload[k] !== undefined && payload[k] !== issue[k]) {
          issue[k] = payload[k];
          changed.push(k);
        }
      });
      const actor = payload.by || 'unknown';
      data.lastCommitMsg = `Issue #${id} ${changed.join(', ')} updated by ${actor}`;
      writeData(data);
      broadcastJSON({ type: 'issue_updated', id, changes: changed, issue });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(issue));
      return;
    }
  }

  res.writeHead(400, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Bad request' }));
}

wss.on('connection', (ws) => console.log('WebSocket connected'));
server.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));