// npm install express express-session axios dotenv
const express = require('express');
const session = require('express-session');
const axios = require('axios');
const path = require('path');
require('dotenv').config();

const app = express();

const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI; // 예: https://your-service.onrender.com/auth/discord/callback
const TARGET_GUILD_ID = '1545469165975117994';
const PORT = process.env.PORT || 3000;

// 로그인된 활성 세션을 메모리에서 추적 (실서비스 시 Redis 등 권장)
const activeSessions = new Map();

// Render 같은 HTTPS 리버스 프록시 뒤에서 세션 쿠키가 정상 동작하도록 설정
app.set('trust proxy', 1);

app.use(session({
  secret: process.env.SESSION_SECRET || 'link-guild-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24, // 24시간
    secure: process.env.NODE_ENV === 'production', // HTTPS 배포 환경에서 쿠키 전송
    sameSite: 'lax'
  }
}));

app.use(express.static(path.join(__dirname, 'public'))); // index.html을 public 폴더에 배치

// 1. 디스코드 로그인 리다이렉트
app.get('/auth/discord', (req, res) => {
  const scope = encodeURIComponent('identify guilds.members.read');
  const redirect = encodeURIComponent(REDIRECT_URI);
  res.redirect(`https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&redirect_uri=${redirect}&response_type=code&scope=${scope}`);
});

// 2. 디스코드 OAuth2 콜백 및 길드/역할 조회
app.get('/auth/discord/callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.redirect('/');

  try {
    // 액세스 토큰 발급
    const tokenRes = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI
    }), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    const accessToken = tokenRes.data.access_token;

    // 유저 기본 정보 조회
    const userRes = await axios.get('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    // 특정 길드 내 멤버 정보 및 역할 조회
    let inGuild = false;
    let roles = [];
    try {
      const memberRes = await axios.get(`https://discord.com/api/users/@me/guilds/${TARGET_GUILD_ID}/member`, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      inGuild = true;
      roles = memberRes.data.roles || [];
    } catch (guildErr) {
      // 404인 경우 해당 서버에 미가입 상태
      inGuild = false;
    }

    req.session.user = {
      isLoggedIn: true,
      id: userRes.data.id,
      username: userRes.data.global_name || userRes.data.username,
      inGuild,
      roles
    };

    res.redirect('/');
  } catch (err) {
    console.error('Discord Auth Error:', err.response?.data || err.message);
    res.redirect('/');
  }
});

// 3. 상태 및 접속자 카운트 API
app.get('/api/status', (req, res) => {
  const now = Date.now();

  // 현재 요청한 유저가 로그인 상태라면 활동 시간 갱신
  if (req.session.user && req.session.user.isLoggedIn) {
    activeSessions.set(req.session.user.id, now);
  }

  // 최근 2분 이내 활동한 로그인 유저만 접속자로 카운트
  for (const [userId, lastSeen] of activeSessions.entries()) {
    if (now - lastSeen > 1000 * 60 * 2) {
      activeSessions.delete(userId);
    }
  }

  res.json({
    onlineLoggedUsers: activeSessions.size,
    user: req.session.user || { isLoggedIn: false }
  });
});

// 4. 로그아웃
app.get('/auth/logout', (req, res) => {
  if (req.session.user) {
    activeSessions.delete(req.session.user.id);
  }
  req.session.destroy(() => {
    res.redirect('/');
  });
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
