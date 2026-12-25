/* 舟土豆的英语课 · 3D 教室 —— 纯前端游戏逻辑 */
(function () {
'use strict';
var T = THREE;
var $ = function (id) { return document.getElementById(id); };
var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
var dist2 = function (a, b, c, d) { return Math.hypot(a - c, b - d); };
var rnd = function (a, b) { return a + Math.random() * (b - a); };
// 移动设备检测：只有「主输入是触摸」的设备才启用触屏 UI。
// 带触摸屏的台式机 / 笔记本（any-pointer: fine 命中，鼠标键盘仍是主输入）一律走键鼠，
// 不会被 maxTouchPoints>0 或 any-pointer:coarse 误判成手机。
var IS_TOUCH = (function () {
  try {
    var qs = new URLSearchParams(location.search), force = qs.get('touch');
    if (force === '1' || force === 'on') return true;
    if (force === '0' || force === 'off') return false;
    var saved = localStorage.getItem('ydcTouch');
    if (saved === '1') return true;
    if (saved === '0') return false;
    var mm = window.matchMedia ? function (q) { return window.matchMedia(q).matches; } : function () { return false; };
    if (/Android|iPhone|iPad|iPod|Windows Phone|Silk|Kindle|Mobile/i.test(navigator.userAgent || '')) return true;
    if (mm('(any-pointer: fine)') || mm('(pointer: fine)')) return false;
    return !!(mm('(pointer: coarse)') ||
              ((navigator.maxTouchPoints || 0) > 0 && mm('(any-pointer: coarse)')));
  } catch (e) { return false; }
})();

/* ============================ 音频（自制预制音轨） ============================ */
var ANAMES = ['ask','quiz','correct','wrong','fire','caught','fall','copygo','bell','bellnote','wake','goback','copyok','knock','jiamo','warn'];
for (var li = 1; li <= 40; li++) ANAMES.push('lecture' + li);   // 40 篇自编阅读讲解
var AU = {};
var lectureAudio = null, lectureName = '';   // lectureName：当前主音轨名，用于判断恢复时是否跨篇
// 默认静音：只有 官方启动器.py 勾选配音（--audio）下发 audio:true 才加载并播放音频
function audioFile(n) { var a = new Audio('audio/' + n + '.mp3'); a.preload = /^lecture/.test(n) ? 'none' : 'auto'; AU[n] = a; return a; }
function initAudio() { ANAMES.forEach(audioFile); }
/* ===== 统一音频状态：睡觉无声 / 卷子不影响 / 柜内减音量 / 暂停后按课堂进度恢复 ===== */
function lectureSilent() { return S.phase === 'sleep' || !!S.sleepFast; }   // 睡觉：一切声音都不播
function teacherSpeaking() {
  // 只有「正常上课且非静音/暂停」时舟土豆才讲话、嘴巴才动；
  // 考试监考、下课（人已去办公室）、睡觉、暂停、菜单/结束一律闭嘴且无声。
  return S.period === 'class' && !S.paused && !lectureSilent() &&
         S.phase !== 'menu' && S.phase !== 'gameover' && S.phase !== 'sleep';
}
function audioVolume() { return (S.cabHidden || S.cabInside >= 0) ? 0.24 : 1; }   // 躲在柜子里声音闷小
function applyAudioVolume() {
  var v = audioVolume();
  for (var k in AU) { if (AU[k]) AU[k].volume = v; }
}
function examVoiceBlocked(n) {
  // 考试时舟土豆只监考不说话：讲课 / 点名 / 丢本子等语音全部静默；仅铃声与「不要做小动作」警告可播
  return S.period === 'exam' && !(/^(warn|bell|bellnote)$/.test(n));
}
function play(n, cb) {
  if (!S.audioOn || lectureSilent() || examVoiceBlocked(n)) { if (cb) cb(); return; }
  var a = AU[n] || audioFile(n);
  a.volume = audioVolume();
  try { a.currentTime = 0; var p = a.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  if (cb) { a.onended = cb; }
}
function muteAllAudio() {   // 进入睡觉：连正在响的音效也一起收掉，保证全程无声
  for (var k in AU) { if (AU[k] && !AU[k].paused) { try { AU[k].pause(); } catch (e) {} } }
}
function lectureNo(i) {
  // 本节课随机抽到的 8 篇；第 i 篇 → 对应一个 1..40 的讲解音轨编号
  var plan = S.lessonPlan;
  if (!plan || !plan.length) return ((i - 1) % 40) + 1;
  return plan[(i - 1) % plan.length];
}
function lectureExpected() {
  // 恢复时算出「现在该讲哪一篇、讲到哪里」：一节课 40 分钟，每 5 分钟一篇
  // 抄家默 / 睡觉 / 暂停 / 考试 / 课间 / 菜单 → 主音频应暂停
  if (!S.audioOn || lectureSilent() || S.paused || S.busy || S.phase === 'copy' ||
      S.period === 'exam' ||   // 考试时舟土豆监考，停止讲评 / 点名的语音
      S.period !== 'class' || (S.phase !== 'class' && S.phase !== 'quiz')) return null;
  var elapsed = clamp(40 - S.minutesLeft, 0, 40);
  var within = clamp(elapsed - (clamp(S.progress, 1, 8) - 1) * 5, 0, 4.999);
  return { name: 'lecture' + lectureNo(S.progress), frac: within / 5 };
}
function seekLecture(a, frac) {
  // preload='none' 的音轨首次播放时 duration 未知；元数据就绪 / 能播 / 开始走时补一次定位，
  // 保证「恢复到该播到哪里」不会因为 loadedmetadata 时 duration 还没算出来而退化成从头播
  if (frac <= 0) { try { a.currentTime = 0; } catch (e) {} return null; }
  var apply = function () {
    var d = a.duration;
    if (!isFinite(d) || d <= 0.1) return false;
    try { a.currentTime = Math.max(0, Math.min(d - 0.08, d * frac)); } catch (e) {}
    return true;
  };
  // loadedmetadata / canplay 阶段 seek 会被随后的 play() 初始化冲掉（实测跳回 0），
  // 所以等真正 playing / 开始走时再定位，timeupdate 兜底；已在播放的同篇恢复可立即定位
  var h = function () {
    if (apply()) { a.removeEventListener('playing', h); a.removeEventListener('timeupdate', h); }
  };
  a.addEventListener('playing', h); a.addEventListener('timeupdate', h);
  if (!a.paused) apply();
  return apply;   // 交给 play() 成功后再补一次定位
}
function syncLectureAudio(fromStart) {
  // 主音频同步：只在状态切换 / 换篇时调用，不每帧 seek，避免来回重播造成错乱
  if (!S.audioOn) return;
  if (S.period === 'exam') {   // 考试：舟土豆监考，主音频绝不播放
    if (lectureAudio) { try { lectureAudio.pause(); } catch (e) {} }
    return;
  }
  applyAudioVolume();                     // 柜内实时减音量（不影响是否播放）
  var exp = lectureExpected();
  if (!exp) {
    if (lectureAudio) { try { lectureAudio.pause(); } catch (e) {} }
    return;
  }
  var a = AU[exp.name] || audioFile(exp.name);
  var same = (lectureName === exp.name);   // 是否仍在同一篇
  if (lectureAudio !== a) {
    if (lectureAudio) { try { lectureAudio.pause(); } catch (e) {} }
    lectureAudio = a; lectureName = exp.name;
  }
  var postSeek = null;
  if (fromStart) seekLecture(a, 0);                       // 开课 / 讲到下一篇：从篇首播
  else if (!same) postSeek = seekLecture(a, exp.frac);    // 跨篇恢复：按课堂进度算出该播到哪里
  else if (!a.paused) return;                            // 同篇且正在播放：不打断
  // 同篇暂停后的恢复：保留暂停位置直接续播（不倒退、不重启）
  a.volume = audioVolume();
  if (a.duration && isFinite(a.duration) && a.currentTime >= a.duration - 0.1) return;  // 这篇已讲完，不重播
  try {
    var p = a.play();
    // play() 真正开始（数据就绪）后再定位一次，避免 preload='none' 音轨的 pending seek 被浏览器丢弃
    if (postSeek && p && p.then) p.then(function () { postSeek(); }).catch(function () {});
    else if (p && p.catch) p.catch(function () {});
  } catch (e) {}
}
function playLecture(i) { syncLectureAudio(true); }   // 兼容旧调用：从当前篇开头播

/* ============================ 状态 ============================ */
var MIN_SEC = 60;               // 真实流速：1 游戏分钟 = 60 现实秒 → 一节课 40 分钟（仅托管脚本 --speed 可改）
var BREAK_MIN = 10;             // 课间 10 分钟
var SEATS = [];
var xs = [-6, -3, 0, 3, 6], zs = [-5.5, -3.6, -1.7, 0.2, 2.1, 4.0, 5.9, 7.8];
zs.forEach(function (z) { xs.forEach(function (x) { SEATS.push({ x: x, z: z }); }); });
var MY_SEAT = 35;               // 最后一排第一个座位
var CABINET = { x: -5.5, z: 8.4 };
// 老师办公室：黑板那面墙（前墙 z=-10）隔壁，室内范围
var OFFICE = { x1: -4, x2: 4, z1: -17.6, z2: -10.3 };
var HD = { x1: -1.3, x2: 1.3, z: 10 };          // 中间柜那块隐藏门（兼容常量）
var HD_X = [-6, -3, 0, 3, 6];                    // 5 个柜子各自背后都有一块隐藏门
var CAB_H = 2.4;                                 // 柜子高度（侧板/柜门都是 2.4）
var HD_W = 2.6, HD_H = CAB_H, WALL_COL = 0xf3ead2; // 隐藏门与柜子一样高，门板/后墙同色同厚
var OD = { x1: -1.1, x2: 1.1, z: -17.6 };       // 办公室外侧墙门洞
var OFFICE_TEACHER = { x: 0.9, z: -13.2 };      // 舟土豆在办公室站的位置
// 每节课固定的 10 个家默词组：取自沪教版（五四学制 / 六三制）七年级上册各单元短语清单
var HOMEWORK = [
  // 第1节 Starter：问候与课堂用语
  ['Good morning','Nice to meet you','My name is','How are you','Thank you','Excuse me','Sit down','Open your book','Listen and repeat','Look at the board'],
  // 第2节 Unit 1 Trying new things
  ['try new things','be curious about','make progress','learn from mistakes','keep trying','give it a try','set a goal','face challenges','never give up','check my progress'],
  // 第3节 Unit 2 Strong mind
  ['deal with difficulties','be proud of','change your mind','follow your heart','had better','accept yourself','talk about','make a time plan','keep on practising','be strong'],
  // 第4节 Unit 3 Jobs
  ['grow up','dream job','work as','in the future','work hard','be good at','be interested in','make sure','on time','under pressure'],
  // 第5节 Unit 4 Smart home
  ['smart home','text message','alarm clock','keep track of','health care','depend on','personal information','sore throat','control smart devices','sense what we need'],
  // 第6节 Unit 5 Films
  ['film poster','film set','traditional culture','paper cutting','lion dancing','Chinese animation','be proud of','young children','a rich taste','in a studio'],
  // 第7节 Unit 6 Mountains and rivers
  ['go hiking','take long walks','breathe fresh air','be full of','go past','flow into','make sure','have a try','in the woods','tourist attraction'],
  // 第8节 沪教版六三制 Unit 5 Off to space 重点短语
  ['space station','do exercise','take photos','get into orbit','thousands of','travel into space','fly to the Moon','in space','walk on the Moon','collect Moon rocks']
];
var READINGS = [{"t": "开学第一天", "en": "The first day", "p": "On the first day at school, I met a girl called Amy. She sat next to me and showed me her new blue ruler. We walked to the classroom together and talked about our summer holiday.", "q": "What is this passage mainly about?", "o": ["It is about the first day", "Greetings in class", "Number thirty-two", "A blue ruler"]}, {"t": "课堂问候", "en": "Greetings in class", "p": "Our English teacher greets us with \"Good morning, everyone\". We answer together and then open our books. She writes A to Z on the green board and asks us to read the letters aloud.", "q": "What is this passage mainly about?", "o": ["The first day", "It is about greetings in class", "Number thirty-two", "A blue ruler"]}, {"t": "32号名牌", "en": "Number thirty-two", "p": "Every student in Class 7A has a small name card. Mine says \"No.32\". When the teacher calls a number, the student with that card stands up and answers a question.", "q": "What is this passage mainly about?", "o": ["The first day", "Greetings in class", "It is about number thirty-two", "A blue ruler"]}, {"t": "蓝色尺子", "en": "A blue ruler", "p": "I could not find my ruler this morning. Amy lent me her blue one and said, \"Here you are.\" After class I gave it back and said thank you. Good friends help each other with small things.", "q": "What is this passage mainly about?", "o": ["The first day", "Greetings in class", "Number thirty-two", "It is about a blue ruler"]}, {"t": "放学前抄词", "en": "Words before school ends", "p": "Before we go home, the teacher asks us to copy ten new words in our exercise books. I write them slowly on the four lines. Then I read them once more at home.", "q": "What is this passage mainly about?", "o": ["It is about words before school ends", "The first day", "Greetings in class", "Number thirty-two"]}, {"t": "学滑冰不放弃", "en": "Learning to skate", "p": "Last winter I tried skating for the first time. I fell down again and again on the ice. My father said, \"Keep trying.\" At last I could move ten metres without falling.", "q": "What is this passage mainly about?", "o": ["Watching beans grow", "It is about learning to skate", "Ten minutes of reading", "Check and try again"]}, {"t": "泡豆子观察", "en": "Watching beans grow", "p": "For our science homework we put some beans in a glass of water. Every morning I wrote down what I saw. On the fifth day a small green leaf came out.", "q": "What is this passage mainly about?", "o": ["Learning to skate", "Ten minutes of reading", "It is about watching beans grow", "Check and try again"]}, {"t": "每天朗读十分钟", "en": "Ten minutes of reading", "p": "I read English aloud for ten minutes every morning. At first my voice was very low. Now I can read a whole page without stopping, and new words are easier to remember.", "q": "What is this passage mainly about?", "o": ["Learning to skate", "Watching beans grow", "Check and try again", "It is about ten minutes of reading"]}, {"t": "检查进步再试", "en": "Check and try again", "p": "Our teacher asks us to look at our own progress each Friday. I compare this week's test with last week's. If something is still wrong, I try a different way to learn it.", "q": "What is this passage mainly about?", "o": ["It is about check and try again", "Learning to skate", "Watching beans grow", "Ten minutes of reading"]}, {"t": "四步学习计划", "en": "A four-step plan", "p": "A good plan has four steps: read, write, ask, and check. I put the four steps on a piece of paper near my desk. When I finish one, I tick it with a blue pen.", "q": "What is this passage mainly about?", "o": ["Learning to skate", "It is about a four-step plan", "Watching beans grow", "Ten minutes of reading"]}, {"t": "带伤跑完比赛", "en": "Finishing the race", "p": "Tom hurt his foot before the school race. His friends asked him to stop, but he walked to the finishing line. He said a strong mind is more important than a fast leg.", "q": "What is this passage mainly about?", "o": ["Talking with Mum", "Three losses", "It is about finishing the race", "A plan every night"]}, {"t": "和妈妈谈感受", "en": "Talking with Mum", "p": "After the game I told Mum that I felt sad. She listened and did not laugh at me. We made a small plan for the next match, and I went to bed much happier.", "q": "What is this passage mainly about?", "o": ["Finishing the race", "Three losses", "A plan every night", "It is about talking with mum"]}, {"t": "输三场也不散", "en": "Three losses", "p": "Our class team lost three games last month. Nobody left the team. We practised every Tuesday and finally won the fourth game together.", "q": "What is this passage mainly about?", "o": ["It is about three losses", "Finishing the race", "Talking with Mum", "A plan every night"]}, {"t": "每晚写计划", "en": "A plan every night", "p": "Before bed I write down three things for the next day. It takes only two minutes. In the morning I know exactly what to do first.", "q": "What is this passage mainly about?", "o": ["Finishing the race", "It is about a plan every night", "Talking with Mum", "Three losses"]}, {"t": "坚强不是不哭", "en": "Being strong", "p": "Being strong does not mean never crying. It means you can say \"I am sad\" and then stand up again. Our teacher wrote this sentence on the board last Monday.", "q": "What is this passage mainly about?", "o": ["Finishing the race", "Talking with Mum", "It is about being strong", "Three losses"]}, {"t": "想当医生", "en": "I want to be a doctor", "p": "My aunt works in a hospital and helps children feel better. I want to be a doctor like her. So I read science books and learn new English words every week.", "q": "What is this passage mainly about?", "o": ["The noodle cook", "Be good at one thing first", "A day as a reporter", "It is about i want to be a doctor"]}, {"t": "面馆厨师", "en": "The noodle cook", "p": "Mr Lin cooks noodles in a small shop near our school. He gets up at five in the morning. He says a good cook must be patient and careful with every bowl.", "q": "What is this passage mainly about?", "o": ["It is about the noodle cook", "I want to be a doctor", "Be good at one thing first", "A day as a reporter"]}, {"t": "先擅长一件事", "en": "Be good at one thing first", "p": "My dream job changes every month. Dad laughs and says, \"Be good at one thing first.\" Now I spend my free time drawing, because drawing makes me quiet and happy.", "q": "What is this passage mainly about?", "o": ["I want to be a doctor", "It is about be good at one thing first", "The noodle cook", "A day as a reporter"]}, {"t": "记者的一天", "en": "A day as a reporter", "p": "A reporter asks questions, takes notes and writes a short story before dinner. Last week a reporter came to our school and showed us her notebook.", "q": "What is this passage mainly about?", "o": ["I want to be a doctor", "The noodle cook", "It is about a day as a reporter", "Be good at one thing first"]}, {"t": "未来的工作", "en": "Jobs in the future", "p": "Some jobs today did not exist twenty years ago. In the future people may work with robots or on space stations. Learning new things will always be useful.", "q": "What is this passage mainly about?", "o": ["I want to be a doctor", "The noodle cook", "Be good at one thing first", "It is about jobs in the future"]}, {"t": "感知你的需要", "en": "Sensing what you need", "p": "A smart home can sense what people need. The lights turn on when you enter the room. The door can tell a stranger from a family member.", "q": "What is this passage mainly about?", "o": ["It is about sensing what you need", "Grandpa has a sore throat", "Do not tell your password", "The broken clock"]}, {"t": "爷爷嗓子疼", "en": "Grandpa has a sore throat", "p": "When Grandpa had a sore throat, the speaker in the kitchen called us. It also sent a message to my mother's phone. Small machines can look after people.", "q": "What is this passage mainly about?", "o": ["Sensing what you need", "It is about grandpa has a sore throat", "Do not tell your password", "The broken clock"]}, {"t": "别把密码给陌生人", "en": "Do not tell your password", "p": "A voice on the phone asked my sister for our home password. She said no and told Mum at once. The teacher says never give a password to a stranger.", "q": "What is this passage mainly about?", "o": ["Sensing what you need", "Grandpa has a sore throat", "It is about do not tell your password", "The broken clock"]}, {"t": "闹钟坏了", "en": "The broken clock", "p": "Our old clock stopped at six forty yesterday. The smart speaker still woke us up on time. Mum said, \"One machine broke, but another one helped.\"", "q": "What is this passage mainly about?", "o": ["Sensing what you need", "Grandpa has a sore throat", "Do not tell your password", "It is about the broken clock"]}, {"t": "更多交谈时间", "en": "More time to talk", "p": "Because the washing machine and the floor cleaner work by themselves, our family has more time to talk after dinner. We now tell stories instead of doing housework.", "q": "What is this passage mainly about?", "o": ["It is about more time to talk", "Sensing what you need", "Grandpa has a sore throat", "Do not tell your password"]}, {"t": "电影海报", "en": "A film poster", "p": "The poster for the new film shows a red paper cutting and a lion dance. Under the picture are the dates and the name of the cinema. Our class will see it on Saturday.", "q": "What is this passage mainly about?", "o": ["A visit to the film studio", "It is about a film poster", "Chinese animation", "Paper cutting for a poster"]}, {"t": "参观片场", "en": "A visit to the film studio", "p": "We visited a film studio last week. A worker showed us how a small model becomes a big mountain on screen. Everything looked different in front of the camera.", "q": "What is this passage mainly about?", "o": ["A film poster", "Chinese animation", "It is about a visit to the film studio", "Paper cutting for a poster"]}, {"t": "中国动画", "en": "Chinese animation", "p": "The short cartoon tells an old Chinese story with new colours. The drawings take two years to finish. Many students in our class watched it twice.", "q": "What is this passage mainly about?", "o": ["A film poster", "A visit to the film studio", "Paper cutting for a poster", "It is about chinese animation"]}, {"t": "剪纸做海报", "en": "Paper cutting for a poster", "p": "For the school film week we made a poster with paper cuttings. We used red paper and small scissors. Our teacher put it beside the classroom door.", "q": "What is this passage mainly about?", "o": ["It is about paper cutting for a poster", "A film poster", "A visit to the film studio", "Chinese animation"]}, {"t": "跟爷爷学舞狮", "en": "Learning the lion dance", "p": "My grandfather teaches lion dancing to children at the weekend. The lion head is heavy, so we practise with a small one first. He says tradition needs young hands.", "q": "What is this passage mainly about?", "o": ["A film poster", "It is about learning the lion dance", "A visit to the film studio", "Chinese animation"]}, {"t": "树林与山", "en": "Woods and hills", "p": "Last Sunday we walked through the woods and up a green hill. The air smelled of rain and leaves. From the top we could see a long river below us.", "q": "What is this passage mainly about?", "o": ["Into the big lake", "Saving strength", "It is about woods and hills", "Three hours on foot"]}, {"t": "流进大湖", "en": "Into the big lake", "p": "The river starts in the hills and runs into a big lake. In summer many birds come to the lake. Our geography teacher drew the whole way on the board.", "q": "What is this passage mainly about?", "o": ["Woods and hills", "Saving strength", "Three hours on foot", "It is about into the big lake"]}, {"t": "登山前蓄力", "en": "Saving strength", "p": "Before climbing a high hill we should save our strength. We walked slowly for the first hour and drank a little water. Fast walkers had to stop earlier.", "q": "What is this passage mainly about?", "o": ["It is about saving strength", "Woods and hills", "Into the big lake", "Three hours on foot"]}, {"t": "走了三小时", "en": "Three hours on foot", "p": "We walked for three hours and reached the camp before dark. My legs were tired but I felt proud. Nobody used a phone on the way.", "q": "What is this passage mainly about?", "o": ["Woods and hills", "It is about three hours on foot", "Into the big lake", "Saving strength"]}, {"t": "什么都不留下", "en": "Leave nothing behind", "p": "Before we left the hill, we put all our paper and bottles into one bag. The guide said, \"Take pictures, leave nothing.\" The woods looked as clean as before.", "q": "What is this passage mainly about?", "o": ["Woods and hills", "Into the big lake", "It is about leave nothing behind", "Saving strength"]}, {"t": "太空站里锻炼", "en": "Exercise on a space station", "p": "Life on a space station is different from life on Earth. There is very little gravity, so astronauts must do exercise every day. They use special machines to keep their bodies strong.", "q": "What is this passage mainly about?", "o": ["Into orbit by rocket", "Why exercise every day", "A practice on Earth", "It is about exercise on a space station"]}, {"t": "乘火箭入轨", "en": "Into orbit by rocket", "p": "The rocket left the ground at nine in the morning. Two hours later the space station was in orbit. The crew sent their first message home at noon.", "q": "What is this passage mainly about?", "o": ["It is about into orbit by rocket", "Exercise on a space station", "Why exercise every day", "A practice on Earth"]}, {"t": "每天锻炼的原因", "en": "Why exercise every day", "p": "On Earth our legs work all the time. In space they do not. That is why two hours of exercise is part of the daily plan for every astronaut.", "q": "What is this passage mainly about?", "o": ["Exercise on a space station", "It is about why exercise every day", "Into orbit by rocket", "A practice on Earth"]}, {"t": "地球上的模拟", "en": "A practice on Earth", "p": "Before going up, the crew practised in a model station on Earth. The rooms were the same size and the machines made the same noise. Practice made the real work easier.", "q": "What is this passage mainly about?", "o": ["Exercise on a space station", "Into orbit by rocket", "It is about a practice on earth", "Why exercise every day"]}, {"t": "太空第一课", "en": "The first lesson from space", "p": "Last year an astronaut gave our school a lesson from space. She showed water in the air and answered our questions. I will never forget that forty minutes.", "q": "What is this passage mainly about?", "o": ["Exercise on a space station", "Into orbit by rocket", "Why exercise every day", "It is about the first lesson from space"]}];
var LESSON_TITLES = [
  '开学第一天','课堂问候','32号名牌','蓝色尺子','放学前抄词',
  '学滑冰不放弃','泡豆子观察','每天朗读十分钟','检查进步再试','四步学习计划',
  '带伤跑完比赛','和妈妈谈感受','输三场也不散','每晚写计划','坚强不是不哭',
  '想当医生','面馆厨师','先擅长一件事','记者的一天','未来的工作',
  '感知你的需要','爷爷嗓子疼','别把密码给陌生人','闹钟坏了','更多交谈时间',
  '电影海报','参观片场','中国动画','剪纸做海报','跟爷爷学舞狮',
  '树林与山','流进大湖','登山前蓄力','走了三小时','什么都不留下',
  '太空站里锻炼','乘火箭入轨','每天锻炼的原因','地球上的模拟','太空第一课'
];
var UNIT_NAMES = ['Starter','Unit 1 Trying new things','Unit 2 Strong mind','Unit 3 Jobs','Unit 4 Smart home','Unit 5 Films','Unit 6 Mountains and rivers','Unit 5 Off to space'];
function homework(n) { return HOMEWORK[(n - 1) % HOMEWORK.length]; }
function unitOf(n) { return UNIT_NAMES[(n - 1) % UNIT_NAMES.length]; }
function makeLessonPlan() {
  // 从 40 篇阅读讲解里随机抽 8 篇作为本节课的讲课顺序（不重复），每节课重新抽
  var pool = [], i, j, k, t;
  for (i = 1; i <= 40; i++) pool.push(i);
  for (j = pool.length - 1; j > 0; j--) { k = Math.floor(Math.random() * (j + 1)); t = pool[j]; pool[j] = pool[k]; pool[k] = t; }
  return pool.slice(0, 8);
}
function makeQuizPlan() {
  // 「时不时」提问：一节课 1~2 次，间隔至少 13 游戏分钟
  var n = Math.random() < 0.6 ? 1 : 2, out = [], t = 9 + Math.floor(Math.random() * 7);
  for (var i = 0; i < n && t <= 37; i++) { out.push(t); t += 13 + Math.floor(Math.random() * 8); }
  return out;
}

var S = {
  hp: 100, happy: 100, stamina: 100, focus: false, classNo: 1, minutesLeft: 40, breakLeft: BREAK_MIN,
  period: 'class', phase: 'menu', progress: 1, minAcc: 0,
  player: { x: SEATS[MY_SEAT].x, z: SEATS[MY_SEAT].z }, outside: false, doorOpen: false,
  busy: false, copyText: '', typed: '', copyReason: '', quizFired: [], pendingQuiz: false, pendingBreak: false,
  knockCD: 0, outsideCD: 0, awayTime: 0, sleepTimer: 0, yaw: 0, pitch: 0.06, fov: 58, quizPlan: [], lessonPlan: [],
  sleepFast: null, paused: false, sleepiness: 0, knownProgress: null, jumpY: 0, jumpV: 0,
  cabOpen: -1, cabInside: -1, cabHidden: false, cabLock: false, cabGrace: 0, exhausted: false, exhaustAcc: 0,
  miniGame: false, gamepadLost: false, speedTest: false, audioOn: false,
  zone: 'classroom', hiddenDoors: [false, false, false, false, false], officeDoor: false, teacherOffice: false, officeSleep: false,
  examOn: false, lectureCount: 0, recentPlans: [], examNo: 0, examPaper: null, examScorePending: null, peerScores: [],
  stats: { quizzes: 0, correct: 0, copies: 0, knocks: 0, sleeps: 0, outsideTrips: 0, falls: 0 },
  bag: ['pen', 'ruler', 'compass', 'gamepad'], sdCard: false, trashSearched: false,
  water: 0, waterFill: null,   // 水杯里的水量（毫升，上限 1500）/ 饮水机 5 秒灌水进度
  cola: 0, colaMode: false, colaSrc: null, colaSeq: 0,   // 当前喷射的那瓶可乐 / 剩余毫升 / 是否喷射 / 可乐瓶编号
  deskSearched: [], trashPulls: 0,   // 本轮已翻过的同学课桌 / 垃圾桶已翻出的物品数（上限 20）
  sheets: [], trashFound: [], pendingExamPaper: null, sheetSeq: 0,
  slot: null, cloud: false, ip: '本机', slots: [],
  zoom: 1
};

/* ============================ UI 小工具 ============================ */
var subTimer = null;
function subtitle(text, dur) {
  // 视角全黑期间不再浮出字幕，保持纯黑
  if (S.phase === 'sleep' && S.sleepFast &&
      S.sleepFast.acc >= Math.min(4, Math.max(1.2, S.sleepFast.seconds * 0.4))) return;
  var el = $('subText'); el.textContent = text; el.classList.add('on');
  clearTimeout(subTimer); subTimer = setTimeout(function () { el.classList.remove('on'); }, (dur || 4) * 1000);
}
function toast(text) {
  var d = document.createElement('div'); d.className = 'toast-item'; d.textContent = text;
  $('toast').appendChild(d); setTimeout(function () { d.remove(); }, 3200);
}
function showPanel(id) {
  if (bagOpen()) { $('bagView').classList.remove('show'); }
  // 关闭弹窗时清掉输入框残留焦点，避免 WASD / G / F / Z 等按键被隐藏输入框吞掉
  try { var ae = document.activeElement; if (ae && ae.tagName === 'INPUT') ae.blur(); } catch (e) {}
  ['startPanel','introPanel','quizPanel','copyPanel','sleepPanel','savePanel','overPanel','scorePanel'].forEach(function (p) { $(p).classList.remove('show'); });
  if (id) {
    if (paperOpen()) closePaperView();
    $(id).classList.add('show');
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  }
  // 主页体系（主页 / 存档 / 介绍）只留标题与三个选项：HUD / 圆环 / 按键条 / toast 全部让位给 3D 背景，
  // 否则点「存档」「介绍」会露出游戏 HUD 与配音 toast，看起来像已经进入游戏
  document.body.classList.toggle('title-mode',
    id === 'startPanel' || (titleFlow && (id === 'introPanel' || id === 'savePanel')));
  var ch = $('crosshair'); if (ch) ch.style.display = id ? 'none' : 'block';
}
/* ============================ 主页 / 标题界面 ============================ */
/* 启动进入主页（背景是 3D 游戏内容）；Esc 也回主页并暂停，选「开始 / 继续游戏」继续 */
var titleSel = 0, titleMode = 'start', titleFlow = false;   // 'start' = 启动时 / 'pause' = Esc 回主页
function titleShowing() { var p = $('startPanel'); return !!(p && p.classList.contains('show')); }
function introShowing() { var p = $('introPanel'); return !!(p && p.classList.contains('show')); }
function saveShowing() { var p = $('savePanel'); return !!(p && p.classList.contains('show')); }
function titleUI() { return titleFlow && (titleShowing() || introShowing() || saveShowing()); }
function renderTitle() {
  var a = document.querySelectorAll('#titleOpts .title-opt');
  for (var i = 0; i < a.length; i++) a[i].classList.toggle('active', i === titleSel);
}
function titleMove(d) { titleSel = (titleSel + d + 3) % 3; renderTitle(); }
function backToTitle() { titleFlow = true; showPanel('startPanel'); renderTitle(); }
function titlePick(i) { titleSel = i; renderTitle(); activateTitle(i); }
function activateTitle(i) {
  if (i === 1) { titleFlow = true; showPanel('savePanel'); refreshSlots(); return; }
  if (i === 2) { titleFlow = true; showPanel('introPanel'); return; }
  titleFlow = false;   // 只有选「开始 / 继续游戏」才真正离开主页体系
  if (titleMode === 'pause') {
    titleMode = 'start'; showPanel(null);
    if (S.paused) togglePause();
  } else {
    S.paused = false; showPanel(null); startGame(false);
  }
}
function goHome() {
  if (S.phase === 'gameover') return;
  if (S.phase === 'menu') { titleMode = 'start'; backToTitle(); return; }
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  if (S.miniGame) closeMiniGame();
  if (paperOpen()) closePaperView();
  if (sheetOpen()) closeSheetView();
  if (bagOpen()) closeBag();
  if (!S.paused) togglePause();
  titleMode = 'pause'; titleFlow = true; titleSel = 0; renderTitle();
  showPanel('startPanel');
}
function updateHUD() {
  setRing('ringHappy', S.happy); setRing('ringHp', S.hp);
  setRing('ringSt', S.stamina); setRing('ringSleepy', S.sleepiness * 10);
  $('ringSleepy').classList.toggle('full', S.sleepiness >= 8);
  $('happyNum').textContent = Math.round(S.happy);
  $('hpNum').textContent = Math.round(S.hp);
  $('staminaNum').textContent = Math.round(S.stamina);
  $('sleepyNum').textContent = S.sleepiness + '/10';
  $('classInfo').innerHTML = (S.period === 'exam' ? '📝 第 ' + S.examNo + ' 次考试 · 剩余 <b>' + S.minutesLeft + '</b> 分钟'
    : S.period === 'class' ? '第 ' + S.classNo + ' 节课 · 剩余 <b>' + S.minutesLeft + '</b> 分钟'
    : '课间休息 · 剩余 <b>' + S.breakLeft + '</b> 分钟');
  // 只有舟土豆「讲到下一篇」时，专注中的玩家才获知真实篇号；否则一直是 ？？？
  $('progressInfo').innerHTML = S.focus
    ? (S.knownProgress
        ? ('🎯 专注中 · 课堂进度：第 <b>' + S.knownProgress + '</b> 篇 · 体力 <b>' + Math.round(S.stamina) + '</b>/100')
        : '🎯 专注中 · 课堂进度：<b>？？？</b>（等舟土豆讲到下一篇）')
    : '课堂进度：<b>？？？</b>（按 G 专注，等讲到下一篇）';
  var mt = $('miniTime');
  if (mt) mt.textContent = (S.period === 'exam'
    ? '📝 第 ' + S.examNo + ' 次考试 · 剩余 ' + S.minutesLeft + ' 分钟'
    : S.period === 'class' ? '第 ' + S.classNo + ' 节课 · 剩余 ' + S.minutesLeft + ' 分钟'
    : '课间休息 · 剩余 ' + S.breakLeft + ' 分钟');
  if (S.period === 'exam') $('progressInfo').innerHTML = '📝 考试中 · 试卷涵盖前两节课的 16 篇阅读（按 <b>V</b> 摊开 / 收起试卷）';
  $('cloudInfo').textContent = '存档：' + (S.cloud ? '云存档 · IP ' + S.ip : '本地模式') + (S.slot ? ' · ' + S.slot : '') + ' · 声音：' + (S.audioOn ? '开（年长女教师）' : '关') + (S.paused ? ' · ⏸ 暂停' : '');
}
var RING_C = 213.6;   // 2πr, r=34
function setRing(id, pct) {
  var el = $(id); if (!el) return;
  var fg = el.querySelector('.fg'); if (!fg) return;
  fg.style.strokeDasharray = (RING_C * clamp(pct, 0, 100) / 100).toFixed(1) + ' ' + RING_C;   // inline style 覆盖 CSS 初始值
}
// hiddenDoor 保留为「中间柜(2)那扇门」的读写镜像，旧代码/存档/测试无需改动；
// 真正的 5 扇门状态在 S.hiddenDoors[i]
Object.defineProperty(S, 'hiddenDoor', {
  get: function () { return S.hiddenDoors[2]; },
  set: function (v) { S.hiddenDoors[2] = !!v; }
});
function happy(v) { S.happy = clamp(S.happy + v, 0, 100); updateHUD(); if (S.happy <= 0) gameOver('开心值归零，圆二船再也不想上英语课了……'); }
function hp(v) { S.hp = clamp(S.hp + v, 0, 100); updateHUD(); if (S.hp <= 0) gameOver('生命值归零，圆二船倒下了……'); }
function stamina(v) {
  S.stamina = clamp(S.stamina + v, 0, 100);
  if (S.stamina <= 0 && !S.exhausted) {
    S.exhausted = true; S.exhaustAcc = 0;
    subtitle('⚠ 体力耗尽！不再直接失败，改为每秒生命值 −3；体力会随时间慢慢恢复，睡觉 / 下课时恢复更快。', 5);
    toast('⚠ 体力耗尽 · 每秒生命值 −3');
  } else if (S.stamina >= 2 && S.exhausted) { S.exhausted = false; S.exhaustAcc = 0; if (!S.miniGame) toast('💪 体力恢复，脱离力竭'); }
  updateHUD();
}
function busyLike() { return ['quiz','copy','sleep','pause'].indexOf(S.phase) >= 0; }
function paperOpen() {
  var v = $('paperView'), e = $('examPaperView'), sv = $('sheetView');
  return !!((v && v.classList.contains('show')) || (e && e.classList.contains('show')) || (sv && sv.classList.contains('show')));
}
function sheetOpen() { var v = $('sheetView'); return !!(v && v.classList.contains('show')); }
function closePaperView() {
  var v = $('paperView'); if (v) v.classList.remove('show');
  var e = $('examPaperView'); if (e) e.classList.remove('show');
  closeSheetView();
  var ch = $('crosshair');
  if (ch && !document.querySelector('.panel.show') && !bagOpen()) ch.style.display = 'block';
}
function activeSheet() {
  var sv = $('sheetView'), e = $('examPaperView'), v = $('paperView');
  if (sv && sv.classList.contains('show')) return sv.querySelector('.sheet');
  if (e && e.classList.contains('show')) return e.querySelector('.sheet');
  if (v && v.classList.contains('show')) return v.querySelector('.sheet');
  return null;
}
var EXAM_CH = ['A', 'B', 'C', 'D'];
function answerIndexOf(n) {
  var r = readingOf(n), idx = -1;
  (r.o || []).forEach(function (o, i) { if (/^It is about/i.test(o) && idx < 0) idx = i; });
  return idx < 0 ? 0 : idx;
}
function makeExamPaper() {
  // 试卷范围：前两节课各 8 篇 = 16 篇，随机抽 10 篇出选择题
  var pool = [];
  (S.recentPlans || []).forEach(function (p) { (p || []).forEach(function (n) { if (pool.indexOf(n) < 0) pool.push(+n); }); });
  for (var i = 1; pool.length < 10 && i <= 40; i++) if (pool.indexOf(i) < 0) pool.push(i);
  for (var j = pool.length - 1; j > 0; j--) { var k = Math.floor(Math.random() * (j + 1)); var t = pool[j]; pool[j] = pool[k]; pool[k] = t; }
  return { active: true, submitted: false, score: null,
    qs: pool.slice(0, 10).map(function (n) { return { n: n, answer: answerIndexOf(n), pick: -1 }; }) };
}
function renderExamPaper() {
  var ep = S.examPaper, box = $('examBody'), sh = document.querySelector('#examPaperView .sheet');
  if (!ep || !box) return;
  var keep = sh ? sh.scrollTop : 0;
  box.innerHTML = ep.qs.map(function (q, i) {
    var r = readingOf(q.n);
    return '<div class="exq"><div class="exq-h"><b>' + (i + 1) + '. ' + r.t + ' / ' + r.en + '</b>' +
      '<span>第 ' + (i + 1) + ' 篇（每题 10 分）</span></div>' +
      '<p class="exp">' + r.p + '</p><p class="exq-q">' + r.q + '</p>' +
      '<div class="exopts">' + r.o.map(function (o, j) {
        return '<label class="exopt' + (q.pick === j ? ' sel' : '') + (ep.submitted ? ' locked' : '') +
          '" data-q="' + i + '" data-c="' + j + '"><b>' + EXAM_CH[j] + '</b> ' + o + '</label>';
      }).join('') + '</div></div>';
  }).join('');
  $('examProgress').textContent = examProgressText();
  $('btnExamSubmit').disabled = ep.submitted;
  $('btnExamSubmit').textContent = ep.submitted ? '✅ 已交卷' : '📝 交卷（锁定答案）';
  if (sh) sh.scrollTop = keep;
}
function showExamPaper() {
  closePaperView();
  var e = $('examPaperView'); if (!e) return;
  e.classList.add('show');
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (x) {}
  var ch = $('crosshair'); if (ch) ch.style.display = 'none';
  renderExamPaper();
}
function examProgressText() {
  var ep = S.examPaper; if (!ep) return '';
  var done = ep.qs.filter(function (q) { return q.pick >= 0; }).length;
  return '已作答 ' + done + ' / ' + ep.qs.length + ' 题' + (ep.submitted ? ' · ✅ 已交卷，等下课铃收卷' : '');
}
function chooseExam(i, j) {
  var ep = S.examPaper; if (!ep || ep.submitted || !ep.qs[i]) return;
  ep.qs[i].pick = j;
  // 局部更新选项高亮，不重绘整份试卷（避免点击时目标节点被换掉 / 滚动位置抖动）
  var qel = document.querySelectorAll('#examBody .exq')[i];
  if (qel) qel.querySelectorAll('.exopt').forEach(function (el, k) { el.classList.toggle('sel', k === j); });
  $('examProgress').textContent = examProgressText();
  drawPapers(); drawBoard();   // 课桌卷子上的已选标记、黑板已作答数同步变化
  autoSave();
}
function submitExamPaper() {
  var ep = S.examPaper; if (!ep || ep.submitted) return;
  ep.submitted = true;
  document.querySelectorAll('#examBody .exopt').forEach(function (el) { el.classList.add('locked'); });
  $('examProgress').textContent = examProgressText();
  $('btnExamSubmit').disabled = true; $('btnExamSubmit').textContent = '✅ 已交卷';
  drawPapers(); drawBoard();
  var done = ep.qs.filter(function (q) { return q.pick >= 0; }).length;
  toast('📝 已交卷（作答 ' + done + '/' + ep.qs.length + ' 题），等下课铃收卷');
  subtitle('📝 试卷已交，答案锁定。舟土豆会在下课铃后收卷，下一节课公布分数。', 5);
  autoSave();
}
function fadeToBlack(on, seconds) {
  var f = $('sleepFade'), ch = $('crosshair');
  if (f) {
    f.style.transitionDuration = Math.min(4, Math.max(1.2, (seconds || 8) * 0.4)) + 's';
    f.style.opacity = on ? '1' : '0';
    f.style.pointerEvents = on ? 'auto' : 'none';
  }
  if (ch) ch.style.display = on ? 'none' : (document.querySelector('.panel.show') ? 'none' : 'block');
}

/* ============================ 存档 ============================ */
function saveData() {
  return { version: 1, savedAt: new Date().toISOString(), hp: S.hp, happy: S.happy, stamina: S.stamina, sleepiness: S.sleepiness, classNo: S.classNo,
    minutesLeft: S.minutesLeft, breakLeft: S.breakLeft, period: S.period, progress: S.progress,
    player: { x: S.player.x, z: S.player.z }, outside: S.outside, doorOpen: S.doorOpen,
    stats: JSON.parse(JSON.stringify(S.stats)), lessonPlan: S.lessonPlan.slice(), exhausted: S.exhausted, gamepadLost: S.gamepadLost,
    lectureCount: S.lectureCount, recentPlans: JSON.parse(JSON.stringify(S.recentPlans || [])), examNo: S.examNo,
    examPaper: S.examPaper ? JSON.parse(JSON.stringify(S.examPaper)) : null,
    examScorePending: S.examScorePending ? JSON.parse(JSON.stringify(S.examScorePending)) : null,
    peerScores: ensurePeerScores().slice(),
    zone: S.zone, hiddenDoor: S.hiddenDoor, hiddenDoors: S.hiddenDoors.slice(), officeDoor: S.officeDoor, teacherOffice: S.teacherOffice,
    bag: S.bag.slice(), sdCard: S.sdCard, trashSearched: S.trashSearched, water: S.water,
    cola: S.cola, colaMode: S.colaMode, colaSrc: S.colaSrc || null, colaSeq: +S.colaSeq || 0,
    deskSearched: (S.deskSearched || []).slice(), trashPulls: +S.trashPulls || 0,
    sheets: JSON.parse(JSON.stringify(S.sheets || [])), trashFound: (S.trashFound || []).slice(),
    pendingExamPaper: S.pendingExamPaper ? JSON.parse(JSON.stringify(S.pendingExamPaper)) : null,
    sheetSeq: +S.sheetSeq || 0 };
}
function applyData(d) {
  if (!d || d.version !== 1) { toast('存档格式不认识'); return false; }
  S.hp = clamp(+d.hp || 100, 1, 100); S.happy = clamp(+d.happy || 100, 1, 100);
  S.stamina = clamp(+d.stamina || 100, 1, 100); S.exhausted = !!(d.exhausted || S.stamina <= 0); S.exhaustAcc = 0;
  S.classNo = +d.classNo || 1; S.minutesLeft = clamp(+d.minutesLeft || 40, 1, 40);
  S.breakLeft = clamp(+d.breakLeft || 10, 1, 10);
  S.period = d.period === 'break' ? 'break' : d.period === 'exam' ? 'exam' : 'class';
  S.progress = clamp(+d.progress || 1, 1, 8); S.stats = d.stats || S.stats;
  S.player.x = (d.player && isFinite(+d.player.x)) ? +d.player.x : SEATS[MY_SEAT].x;
  S.player.z = (d.player && isFinite(+d.player.z)) ? +d.player.z : SEATS[MY_SEAT].z;
  S.outside = !!d.outside; S.doorOpen = S.period === 'break' && !!d.doorOpen;
  S.zone = (d.zone === 'office' || d.zone === 'outside') ? d.zone : (S.outside ? 'outside' : 'classroom');
  S.outside = (S.zone === 'outside');
  S.hiddenDoors = [false, false, false, false, false];
  if (Array.isArray(d.hiddenDoors)) d.hiddenDoors.forEach(function (v, i) { if (i < 5) S.hiddenDoors[i] = !!v; });
  else if (typeof d.hiddenDoor === 'boolean') S.hiddenDoors[2] = d.hiddenDoor;   // 旧存档兼容：只记录中间柜
  S.officeDoor = !!d.officeDoor; S.teacherOffice = !!d.teacherOffice; S.officeSleep = false;
  syncHiddenDoor(); syncDeskPad();
  S.phase = S.period === 'exam' ? 'exam' : S.period === 'class' ? 'class' : 'break'; S.busy = false; S.pendingQuiz = false; S.pendingBreak = false; S.paused = false; S.focus = false;
  S.cabOpen = -1; S.cabInside = -1; S.cabHidden = false; S.cabLock = false; syncCabinets();
  S.sleepiness = 0; S.knownProgress = null; S.jumpY = 0; S.jumpV = 0; S.exhausted = (S.stamina <= 0); S.exhaustAcc = 0;
  S.gamepadLost = !!d.gamepadLost; S.miniGame = false; closeMiniGame();
  S.bag = (Array.isArray(d.bag) && d.bag.length) ? d.bag.filter(function (x) { return typeof x === 'string'; }) : defaultBag();
  // 自带物品补发：老存档（4 件开局）读档后在圆规与游戏机之间补上放大镜
  if (S.bag.indexOf('magnifier') < 0) {
    var gi = S.bag.indexOf('gamepad'); if (gi < 0) gi = S.bag.length;
    S.bag.splice(gi, 0, 'magnifier');
  }
  S.sdCard = !!d.sdCard || S.bag.indexOf('sd') >= 0;
  if (S.sdCard && S.bag.indexOf('sd') < 0) S.bag.push('sd');
  S.trashSearched = !!d.trashSearched || S.sdCard;
  S.water = clamp(+d.water || 0, 0, WATER_CAP); S.waterFill = null;
  S.colaSeq = +d.colaSeq || 0;
  S.bag.forEach(function (x) { var m = /^cola:(\d+)$/.exec(x); if (m) S.colaSeq = Math.max(S.colaSeq, +m[1]); });
  S.colaSrc = (typeof d.colaSrc === 'string' && S.bag.indexOf(d.colaSrc) >= 0) ? d.colaSrc : null;
  S.cola = S.colaSrc ? clamp(+d.cola || 0, 0, COLA_CAP) : 0;
  S.colaMode = !!S.colaSrc && S.cola > 0; syncSprayColor();
  S.deskSearched = Array.isArray(d.deskSearched) ? d.deskSearched.filter(function (x) { return typeof x === 'number'; }).slice() : [];
  S.trashPulls = clamp(+d.trashPulls || 0, 0, 20);
  // 完成的试卷 / 垃圾桶已翻出的一次性物品 / 即将考试的固定题目（兼容旧存档）
  S.sheets = Array.isArray(d.sheets) ? d.sheets.filter(function (x) {
    return x && typeof x.id === 'string' && Array.isArray(x.qs) && x.qs.length;
  }).map(function (x) {
    return { id: x.id, kind: x.kind === 'mine' ? 'mine' : 'full', examNo: +x.examNo || 1,
      score: +x.score || 0, qs: x.qs.map(function (q) { return { n: +q.n, answer: +q.answer, pick: +q.pick }; }) };
  }) : [];
  S.sheetSeq = +d.sheetSeq || S.sheets.length;
  S.trashFound = Array.isArray(d.trashFound) ? d.trashFound.filter(function (x) { return typeof x === 'string'; }).slice() : [];
  if (!d.trashFound && (d.sdCard || d.trashSearched) && S.trashFound.indexOf('sd') < 0) S.trashFound.push('sd');
  S.sheets.forEach(function (x) { if (x.kind === 'full') { var k = 'full:' + x.examNo; if (S.trashFound.indexOf(k) < 0) S.trashFound.push(k); } });
  S.pendingExamPaper = (d.pendingExamPaper && d.pendingExamPaper.qs && d.pendingExamPaper.qs.length) ? d.pendingExamPaper : null;
  closeSheetView();
  renderBag(); syncSdEnter(); if (S.sdCard) sdLoad();
  S.quizPlan = makeQuizPlan();
  S.lessonPlan = (d.lessonPlan && d.lessonPlan.length === 8 && d.lessonPlan.every(function (n) { return +n >= 1 && +n <= 40; })) ? d.lessonPlan.map(Number) : makeLessonPlan();
  S.lectureCount = +d.lectureCount || 0; S.examNo = +d.examNo || 0;
  S.recentPlans = (d.recentPlans && d.recentPlans.length) ? d.recentPlans.map(function (p) { return p.map(Number); }) : [];
  S.examScorePending = d.examScorePending || null;
  S.examPaper = (d.examPaper && d.examPaper.qs && d.examPaper.qs.length) ? d.examPaper : null;
  if (S.period === 'exam' && !S.examPaper) S.examPaper = makeExamPaper();   // 读档兜底：考试时桌面贴图/试卷界面必须有题
  S.peerScores = validPeerScores(d.peerScores) ? d.peerScores.map(Number) : makeInitialPeerScores();
  S.yaw = 0; S.pitch = 0.06;
  showPanel(null); updateHUD(); syncPlayer(); syncDoor(); drawBoard(); syncPapers(); fadeToBlack(false);
  if (S.period === 'exam' && S.examPaper) showExamPaper(); else closePaperView();
  if (S.period === 'class') syncLectureAudio(true);   // 读档：按存档课次续上讲课
  subtitle('读取存档成功：第 ' + S.classNo + ' 节课，继续加油！', 4); toast('已读取存档');
  return true;
}
async function detectCloud() {
  try {
    var r = await fetch('api/ping', { cache: 'no-store' });
    if (!r.ok) throw 0;
    var j = await r.json();
    if (j && j.ok) { S.cloud = true; S.ip = j.ip || 'unknown'; }
  } catch (e) { S.cloud = false; }
  if (S.cloud) {
    try {
      var c = await (await fetch('api/config', { cache: 'no-store' })).json();
      if (c && c.ok) {
        if (c.minSec && +c.minSec > 0) {
          MIN_SEC = clamp(+c.minSec, 0.05, 60); S.speedTest = MIN_SEC < 60;
          setTimeout(function () { toast('测试加速模式：1 游戏分钟 = ' + MIN_SEC + ' 秒'); }, 900);
        }
        if (c.audio) {
          S.audioOn = true; initAudio();
          setTimeout(function () { toast('🔊 已开启配音：年纪较大的女教师'); }, 1200);
        }
        // 考试由官方启动器开关下发（默认关闭）；兼容几种字段名，方便自行编译的新启动器
        if (c.exam || c.examMode || c.examOn) {
          S.examOn = true;
          setTimeout(function () { toast('📝 考试模式已开启：每上两节课一次 40 分钟考试'); }, 1500);
        }
      }
    } catch (e) {}
  }
  if (!S.cloud) {
    try { S.ip = new URLSearchParams(location.search).get('ip') || '本机'; } catch (e) {}
  }
  updateSaveModeText();
  updateHUD(); refreshSlots();
  if (S.audioOn && S.phase !== 'menu' && S.period === 'class') syncLectureAudio(true);
  startConfigPoll();
}
function updateSaveModeText() {
  $('saveMode').textContent = (S.cloud
    ? '☁️ 云存档已启用：IP ' + S.ip + ' → cloud_saves/' + S.ip + '/ 文件夹，可开多个存档。'
    : '💾 本地存档模式（纯静态托管）：浏览器 localStorage 多存档，可导出/导入 JSON；用 官方启动器.py 启动即自动启用按 IP 分文件夹的云存档。')
    + (S.speedTest ? ' ⚡ 测试加速：1 游戏分钟 = ' + MIN_SEC + ' 秒。' : ' ⏱ 真实流速：1 游戏分钟 = 60 秒。')
    + (S.audioOn ? ' 🔊 配音已开启（年长女教师）。' : ' 🔇 默认静音；官方启动器里勾选配音（--audio）可开启。')
    + (S.examOn ? ' 📝 考试已开启（每两节课一次）。' : ' 📝 考试关闭（官方启动器勾选开启考试 / --exam）。');
}
// 启动器里改设置 → 停止服务 → 启动服务后，已打开的页面自动感知，不需要手动刷新
var cfgPoll = { exam: -1, audio: -1, minSec: -1, rev: -1 };
function applyConfigHot(c) {
  if (!c || !c.ok) return;
  var exam = !!(c.exam || c.examMode || c.examOn) ? 1 : 0;
  var audio = c.audio ? 1 : 0;
  var ms = (c.minSec && +c.minSec > 0) ? clamp(+c.minSec, 0.05, 60) : 60;
  if (cfgPoll.rev < 0) {
    cfgPoll.exam = exam; cfgPoll.audio = audio; cfgPoll.minSec = ms; cfgPoll.rev = +c.rev || 0;
    S.examOn = !!exam; S.audioOn = !!audio; MIN_SEC = ms; S.speedTest = ms < 60;
    if (S.audioOn) initAudio();
    updateSaveModeText(); updateHUD();
    return;
  }
  var changed = 0;
  if (exam !== cfgPoll.exam) {
    cfgPoll.exam = exam; S.examOn = !!exam;
    toast(exam ? '📝 考试模式已开启（启动器设置已生效）' : '📝 考试模式已关闭（启动器设置已生效）'); changed = 1;
  }
  if (audio !== cfgPoll.audio) {
    cfgPoll.audio = audio; S.audioOn = !!audio;
    if (audio) initAudio();
    toast(audio ? '🔊 配音已开启（启动器设置已生效）' : '🔇 配音已关闭（启动器设置已生效）'); changed = 1;
    if (audio && S.phase !== 'menu' && S.period === 'class') syncLectureAudio(true);
  }
  if (ms !== cfgPoll.minSec) {
    cfgPoll.minSec = ms; MIN_SEC = ms; S.speedTest = ms < 60;
    toast(S.speedTest ? '⚡ 测试加速：1 游戏分钟 = ' + ms + ' 秒' : '⏱ 已恢复真实流速'); changed = 1;
  }
  cfgPoll.rev = +c.rev || 0;
  if (changed) { updateSaveModeText(); updateHUD(); }
}
function startConfigPoll() {
  (function tick() {
    setTimeout(tick, 1500);   // 先排下一轮：服务重启时某次请求挂起也不会断掉轮询
    fetch('api/config', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(applyConfigHot)
      .catch(function () {});
  })();
}
function localSlots() { try { return JSON.parse(localStorage.getItem('ydc_slots') || '[]'); } catch (e) { return []; } }
async function refreshSlots() {
  var list = [];
  if (S.cloud) {
    try { var j = await (await fetch('api/slots')).json(); list = (j.slots || []).map(function (o) { return { slot: o.slot, savedAt: o.savedAt }; }); } catch (e) {}
  } else {
    list = localSlots().map(function (n) {
      var d = null; try { d = JSON.parse(localStorage.getItem('ydc_' + n) || 'null'); } catch (e) {}
      return { slot: n, savedAt: d && d.savedAt };
    });
  }
  S.slots = list;
  var el = $('saveList'); el.innerHTML = '';
  if (!list.length) el.innerHTML = '<div style="padding:14px;color:#999;text-align:center">还没有存档，先在下面输入名字新建一个吧</div>';
  list.forEach(function (o) {
    var d = document.createElement('div'); d.className = 'slot' + (S.slot === o.slot ? ' sel' : '');
    d.innerHTML = '<span>📁 ' + o.slot + '</span><small>' + (o.savedAt ? new Date(o.savedAt).toLocaleString('zh-CN') : '空') + '</small>';
    d.onclick = function () { S.slot = o.slot; $('slotInput').value = o.slot; refreshSlots(); updateHUD(); };
    el.appendChild(d);
  });
}
function ensureSlot() {
  if (!S.slot) { var v = $('slotInput').value.trim(); if (v) S.slot = v; }
  if (!S.slot) { toast('先选一个存档，或输入名字新建'); return false; }
  return true;
}
async function doSave(silent) {
  if (!ensureSlot()) return;
  var data = saveData();
  if (S.cloud) {
    try {
      var r = await fetch('api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slot: S.slot, data: data }) });
      var j = await r.json(); if (!j.ok) throw new Error(j.err || '保存失败');
    } catch (e) { toast('云存档失败：' + e.message); return; }
  } else {
    localStorage.setItem('ydc_' + S.slot, JSON.stringify(data));
    var names = localSlots(); if (names.indexOf(S.slot) < 0) { names.push(S.slot); localStorage.setItem('ydc_slots', JSON.stringify(names)); }
  }
  if (!silent) toast('已保存到「' + S.slot + '」');
  updateHUD(); refreshSlots();
}
async function doLoad() {
  if (!ensureSlot()) return;
  var d = null;
  if (S.cloud) {
    try { var j = await (await fetch('api/load?slot=' + encodeURIComponent(S.slot))).json(); d = j.data && (j.data.data || j.data); } catch (e) { toast('读取失败'); return; }   // 云端返回 {slot,ip,data:存档}
  } else { try { d = JSON.parse(localStorage.getItem('ydc_' + S.slot) || 'null'); } catch (e) {} }
  if (!d) { toast('这个存档是空的'); return; }
  if (S.phase === 'menu' || S.phase === 'gameover') { startGame(true); }
  titleMode = 'start'; titleFlow = false;   // 读档成功即离开主页体系（applyData 会解除暂停并关闭面板）
  applyData(d);
}
async function doDelete() {
  if (!S.slot) { toast('先选中一个存档'); return; }
  if (S.cloud) { await fetch('api/delete?slot=' + encodeURIComponent(S.slot)); }
  else { localStorage.removeItem('ydc_' + S.slot); localStorage.setItem('ydc_slots', JSON.stringify(localSlots().filter(function (n) { return n !== S.slot; }))); }
  toast('已删除「' + S.slot + '」'); S.slot = null; refreshSlots(); updateHUD();
}
function doExport() {
  if (!ensureSlot()) return;
  var b = new Blob([JSON.stringify(saveData(), null, 2)], { type: 'application/json' });
  var a = document.createElement('a'); a.href = URL.createObjectURL(b);
  a.download = '舟土豆英语课_' + S.ip + '_' + S.slot + '.json'; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  toast('已导出存档 JSON');
}
function autoSave() { if (S.slot) doSave(true); }

/* ============================ 3D 场景 ============================ */
var renderer, scene, camera, playerMesh, teacher, mouth, book, doorPivot, doorPivot2, students = [], deskGroups = [], cabinets = [];
var boardCanvas, boardTex, paperCanvas, paperTex, paperMat, papers = [];
var autoWalk = null, throwBook = null, camZoom = 1, teacherWalk = null, teacherFlash = 0, rayCaster = null, rayCenter = null, bars = [], exArms = [];
// 水枪喷水：鼠标按住每 100 毫秒消耗水杯 2 毫升；老师被喷到会擦脸并说台词
var teacherArm = null, sprayFx = null, splashFx = null, splashPos = null;
var sprayOn = false, sprayAcc = 0, spraySaveAcc = 0, sprayFxT = 0, sprayLen = 20, splashFxT = 0, teacherWipe = 0, wipeCD = 0, sprayLast = 0;
var SPRAY_STEP = 0.1, SPRAY_ML = 2, SPRAY_LINE = '🥔 舟土豆擦擦脸：「大晴天的怎么下雨了？」';
var SPRAY_COLA_LINE = '🥔 舟土豆擦擦脸：「大晴天的怎么又下雨了，而且这次怎么黏黏的」';
var SPRAY_RANGE = 22;   // 射程：从最后一排座位也能滋到讲台的舟土豆
var COLA_CAP = 500;     // 一瓶塑料瓶装可口可乐 500 毫升
// 被篮球砸中：生命值 −1，短冷却防止同一颗球每帧连扣；纯运行时，不进存档
var ballHitCd = 0;
function syncSprayColor() {
  if (sprayFx) sprayFx.material.color.setHex(S.colaMode ? 0x4a2412 : 0x7fc4e8);
  if (splashFx) splashFx.material.color.setHex(S.colaMode ? 0x7a4526 : 0x9fddff);
}
var hdPivots = [], hdAims = [], odPivot = null, deskPad = null, trashBin = null;
var chalkBox = null, waterDispenser = null, playground = null, shopCounter = null, sewer = null, shopGroup = null;
var SHOP_WALL_BOXES = [];   // 小卖部墙板碰撞盒（留门洞）   // 办公室粉笔盒 / 垃圾桶旁饮水机 / 操场   // 5 扇隐藏门 / 5 个固定瞄准靶 / 办公室门 / 办公桌上的游戏机 / 墙角垃圾桶
function inPlayground(x, z, margin) {
  var r = 9 + (margin || 0), hl = 9;
  var dx = Math.abs(x - 26), dz = Math.max(0, Math.abs(z) - hl);
  return dx <= r && (dx * dx + dz * dz <= r * r);
}
function mat(c) { return new T.MeshLambertMaterial({ color: c }); }
function box(w, h, d, color, x, y, z) {
  var m = new T.Mesh(new T.BoxGeometry(w, h, d), mat(color)); m.position.set(x, y, z); scene.add(m); return m;
}
function ball(r, color, x, y, z, seg) {
  var m = new T.Mesh(new T.SphereGeometry(r, seg || 14, seg ? 12 : 10), mat(color)); m.position.set(x, y, z); scene.add(m); return m;
}
function label(text, color) {
  var c = document.createElement('canvas'); c.width = 256; c.height = 72;
  var g = c.getContext('2d'); g.fillStyle = color || '#fff8dc'; g.fillRect(0, 0, 256, 72);
  g.strokeStyle = '#8a5a16'; g.lineWidth = 5; g.strokeRect(3, 3, 250, 66);
  g.fillStyle = '#7a4a10'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.fillText(text, 128, 51);
  var t = new T.CanvasTexture(c); var s = new T.Sprite(new T.SpriteMaterial({ map: t, transparent: true }));
  s.scale.set(1.5, 0.42, 1); return s;
}
function lessonTitle(n) { return LESSON_TITLES[clamp(n, 1, 40) - 1] || ('第 ' + n + ' 篇'); }
function readingOf(n) { return READINGS[clamp(n, 1, 40) - 1]; }
function wrapLines(g, text, maxChars) {
  var words = text.split(' '), lines = [], cur = '';
  words.forEach(function (w) { if ((cur + ' ' + w).trim().length > maxChars) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); });
  if (cur) lines.push(cur); return lines;
}
function unitOfLesson(n) { return UNIT_NAMES[Math.floor((clamp(n, 1, 40) - 1) / 5)] || 'Starter'; }
function drawPapers() {
  if (!paperCanvas) return;
  var g = paperCanvas.getContext('2d'), exam = (S.period === 'exam'),
      plan = (S.lessonPlan && S.lessonPlan.length === 8) ? S.lessonPlan : [1, 2, 3, 4, 5, 6, 7, 8],
      qs = (exam && S.examPaper && S.examPaper.qs) ? S.examPaper.qs : null;
  // 读档损坏 / 异常状态下 period=exam 却没有试卷数据：也要画出「考试卷」贴图，
  // 绝不因 q.n 报错让桌面贴图停留在上一节课的白色阅读卷
  if (exam && (!qs || !qs.length)) {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1024, 1440);
    g.strokeStyle = '#d8d8d8'; g.lineWidth = 4; g.strokeRect(10, 10, 1004, 1420);
    g.textAlign = 'center'; g.fillStyle = '#333'; g.font = 'bold 30px sans-serif';
    g.fillText('7A ENGLISH  ·  考试卷（10 道选择题）', 512, 48);
    g.fillStyle = '#888'; g.font = '18px sans-serif';
    g.fillText('EXAM  ·  考试时间 剩余 ' + S.minutesLeft + ' / 40 分钟', 512, 78);
    if (paperTex) paperTex.needsUpdate = true;
    return;
  }
  var N = exam ? (qs ? qs.length : 10) : 8;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1024, 1440);
  g.strokeStyle = '#d8d8d8'; g.lineWidth = 4; g.strokeRect(10, 10, 1004, 1420);
  g.textAlign = 'center'; g.fillStyle = '#333'; g.font = 'bold 30px sans-serif';
  g.fillText(exam ? '7A ENGLISH  ·  考试卷（' + N + ' 道选择题）' : '7A ENGLISH  ·  本节课阅读卷（8 篇阅读理解）', 512, 48);
  g.fillStyle = '#888'; g.font = '18px sans-serif';
  // 考试卷与黑板一样写考试时间；剩余分钟随课堂计时动态变化
  g.fillText(exam ? ('EXAM  ·  考试时间 剩余 ' + S.minutesLeft + ' / 40 分钟') : 'READING', 512, 78);
  g.textAlign = 'left';
  for (var i = 0; i < N; i++) {
    var q = exam ? qs[i] : null, n = exam ? q.n : plan[i], r = readingOf(n);
    var y = 100 + i * (exam ? 132 : 165);
    g.fillStyle = '#222'; g.font = 'bold 21px sans-serif';
    g.fillText((i + 1) + '. ' + r.t + ' / ' + r.en + (exam ? '   (每题 10 分)' : ''), 40, y + 20);
    g.fillStyle = '#444'; g.font = '17px monospace';
    wrapLines(g, r.p, exam ? 112 : 96).forEach(function (ln, k) { g.fillText(ln, 40, y + 40 + k * 20); });
    g.fillStyle = '#2a6fb5'; g.font = '16px sans-serif';
    if (exam) {
      g.fillText('Q: ' + r.q, 40, y + 82);
      r.o.forEach(function (o, j) {
        var ch = EXAM_CH[j], picked = (q.pick === j);
        g.fillStyle = picked ? '#c0392b' : '#555'; g.font = picked ? 'bold 15px sans-serif' : '15px sans-serif';
        // 四个选项 2×2 排布，选项文字太长时截短，保证卷面不糊
        var txt = (picked ? '● ' : '○ ') + ch + '. ' + o;
        g.fillText(txt.length > 54 ? txt.slice(0, 52) + '…' : txt,
                   40 + (j % 2) * 480, y + 102 + Math.floor(j / 2) * 18);
      });
    } else {
      g.fillText('Q: ' + r.q + '   A. ' + r.o[0] + '  B. ' + r.o[1], 40, y + 130);
      g.fillText('C. ' + r.o[2] + '  D. ' + r.o[3], 40, y + 152);
    }
    g.strokeStyle = '#e6e6e6'; g.lineWidth = 2; g.beginPath(); g.moveTo(40, y + (exam ? 128 : 162)); g.lineTo(984, y + (exam ? 128 : 162)); g.stroke();
  }
  if (paperTex) paperTex.needsUpdate = true;
}
function syncPapers() { papers.forEach(function (m) { m.visible = (S.period === 'class' || S.period === 'exam'); }); }
function drawBoard() {
  if (!boardCanvas) return;
  var g = boardCanvas.getContext('2d');
  if (S.period === 'exam') {
    g.fillStyle = '#20503c'; g.fillRect(0, 0, 1024, 420);
    g.strokeStyle = '#a98552'; g.lineWidth = 18; g.strokeRect(9, 9, 1006, 402);
    g.textAlign = 'center'; g.fillStyle = '#ffe9a8'; g.font = 'bold 30px sans-serif';
    g.fillText('7A ENGLISH  ·  EXAM', 512, 50);
    g.font = 'bold 17px monospace'; g.fillText('A B C D E F G H I J K L M N O P Q R S T U V W X Y Z', 512, 82);
    g.font = 'bold 28px sans-serif';
    g.fillText('📝 考试时间  ·  剩余 ' + S.minutesLeft + ' / 40 分钟', 512, 148);
    g.font = '19px sans-serif'; g.fillText('考试范围：前两节课讲过的内容', 512, 200);
    g.fillText('考试期间不许翻书', 512, 240);
    if (boardTex) boardTex.needsUpdate = true;
    drawPapers();   // 课桌考试卷与黑板同步刷新（考试时间 / 作答标记都动态变化）
    return;
  }
  var plan = (S.lessonPlan && S.lessonPlan.length === 8) ? S.lessonPlan : [1, 2, 3, 4, 5, 6, 7, 8];
  var n = clamp(S.progress || 1, 1, 8), no = plan[n - 1], r = readingOf(no);
  g.fillStyle = '#20503c'; g.fillRect(0, 0, 1024, 420);
  g.strokeStyle = '#a98552'; g.lineWidth = 18; g.strokeRect(9, 9, 1006, 402);
  g.textAlign = 'center'; g.fillStyle = '#ffe9a8'; g.font = 'bold 26px sans-serif';
  g.fillText('7A ENGLISH  ·  READING', 512, 40);
  g.fillStyle = '#f3f6e8'; g.font = 'bold 17px monospace';
  g.fillText('A B C D E F G H I J K L M N O P Q R S T U V W X Y Z', 512, 66);
  g.textAlign = 'left'; g.fillStyle = '#ffe9a8'; g.font = 'bold 25px sans-serif';
  g.fillText(r.t + ' / ' + r.en + '  (' + unitOfLesson(no) + ')', 36, 102);
  g.fillStyle = '#ffffff'; g.font = '20px monospace';
  wrapLines(g, r.p, 88).forEach(function (ln, k) { g.fillText(ln, 36, 136 + k * 28); });
  g.fillStyle = '#cfe8c0'; g.font = 'bold 19px sans-serif'; g.fillText(r.q, 36, 262);
  g.fillStyle = '#eaf6e2'; g.font = '18px sans-serif';
  g.fillText('A. ' + r.o[0] + '     B. ' + r.o[1], 36, 294);
  g.fillText('C. ' + r.o[2] + '     D. ' + r.o[3], 36, 322);
  g.fillStyle = '#9ec7a3'; g.font = '17px sans-serif';
  g.fillText('Read the passage and choose the best answer.', 36, 376);
  if (boardTex) boardTex.needsUpdate = true;
  drawPapers();
}
function init3D() {
  scene = new T.Scene(); scene.background = new T.Color(0x9fd2ee); scene.fog = new T.Fog(0x9fd2ee, 45, 95);
  camera = new T.PerspectiveCamera(58, innerWidth / innerHeight, 0.05, 260);   // near 调小，贴柜/贴墙时近处板不被裁掉
  renderer = new T.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6)); renderer.setSize(innerWidth, innerHeight);
  $('scene').appendChild(renderer.domElement);
  scene.add(new T.AmbientLight(0xffffff, 0.72));
  var sun = new T.DirectionalLight(0xfff2d0, 0.75); sun.position.set(12, 22, 8); scene.add(sun);
  var lamp = new T.PointLight(0xffffff, 0.45, 40); lamp.position.set(0, 4.6, 0); scene.add(lamp);

  // 室外平地
  var ground = new T.Mesh(new T.PlaneGeometry(120, 100), mat(0x8ec97a)); ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; scene.add(ground);
  // 室外体育角：单杠（引体向上）与双杠（双臂撑起）
  bars = [];
  function barPost(x, z, h, col) { box(0.12, h, 0.12, col, x, h / 2, z); }
  (function () {
    var gx = 13.5, gz = -3.0;
    barPost(gx - 1.0, gz, 2.15, 0x5b6b7a); barPost(gx + 1.0, gz, 2.15, 0x5b6b7a);
    box(2.12, 0.08, 0.08, 0xd8dde2, gx, 2.15, gz);
    bars.push({ kind: 'high', x: gx, z: gz, name: '单杠' });
    var px = 13.5, pz = 3.4;
    [-0.5, 0.5].forEach(function (ox) {
      [-1.0, 1.0].forEach(function (oz) { barPost(px + ox, pz + oz, 1.45, 0x5b6b7a); });
      box(0.08, 0.07, 2.1, 0xd8dde2, px + ox, 1.45, pz);
    });
    bars.push({ kind: 'parallel', x: px, z: pz, name: '双杠' });
  })();

  // ===== 新增的操场：教室门(x=8, 朝 +x)出去直走即到；「矩形 + 两端半圆」的胶囊形场地 =====
  // 长轴沿 z，与教室门朝向垂直；外圈红色跑道，内部绿色篮球场（两端各一个篮球架）
  playground = (function () {
    var CX = 26, CZ = 0, HALF_L = 9, R = 9, LANE = 2.2;
    var CW = 11, CL = 20;                 // 篮球场：宽(x) 11，长(z) 20
    var g = new T.Group(); scene.add(g);
    function addBox(w, h, d, col, x, y, z, parent, basic) {
      var m = new T.Mesh(new T.BoxGeometry(w, h, d),
        basic ? new T.MeshBasicMaterial({ color: col }) : mat(col));
      m.position.set(x, y, z); (parent || g).add(m); return m;
    }
    // Shape 用 (x, z) 直接建模：rotation.x = +90° 后 Shape 的 y 变成世界 z
    function stadium(radius, halfLen) {
      var s = new T.Shape();
      s.moveTo(CX + radius, CZ - halfLen);
      s.lineTo(CX + radius, CZ + halfLen);
      s.absarc(CX, CZ + halfLen, radius, 0, Math.PI, false);        // +z 端半圆
      s.lineTo(CX - radius, CZ - halfLen);
      s.absarc(CX, CZ - halfLen, radius, Math.PI, Math.PI * 2, false); // -z 端半圆
      s.closePath(); return s;
    }
    function flat(shape, color, y) {
      var m = new T.Mesh(new T.ShapeGeometry(shape, 48),
        new T.MeshLambertMaterial({ color: color, side: T.DoubleSide }));
      m.rotation.x = Math.PI / 2; m.position.y = y; g.add(m); return m;
    }
    var base = flat(stadium(R, HALF_L), 0xcdd6cd, 0.006);              // 胶囊形平地
    var ring = stadium(R, HALF_L); ring.holes.push(stadium(R - LANE, HALF_L));
    var track = flat(ring, 0xc0392b, 0.014);                            // 外圈红色跑道
    // 跑道分道线（内外各一条细白线，勾出跑道轮廓）
    function stadiumLine(radius, halfLen, y, col) {
      var s = stadium(radius, halfLen), pts = s.getPoints(96), pos = [];
      for (var i = 0; i < pts.length; i++) pos.push(new T.Vector3(pts[i].x, y, pts[i].y));
      var geo = new T.BufferGeometry().setFromPoints(pos);
      var l = new T.LineLoop(geo, new T.LineBasicMaterial({ color: col }));
      g.add(l); return l;
    }
    stadiumLine(R - 0.12, HALF_L, 0.032, 0xffffff);
    stadiumLine(R - LANE + 0.12, HALF_L, 0.032, 0xffffff);
    // 内部绿色篮球场
    var court = new T.Mesh(new T.PlaneGeometry(CW, CL),
      new T.MeshLambertMaterial({ color: 0x2f8f57, side: T.DoubleSide }));
    court.rotation.x = -Math.PI / 2; court.position.set(CX, 0.024, CZ); g.add(court);
    function stripe(w, d, x, z) { return addBox(w, 0.014, d, 0xffffff, x, 0.036, z, g, true); }
    stripe(0.09, CL, CX - CW / 2, CZ); stripe(0.09, CL, CX + CW / 2, CZ);
    stripe(CW, 0.09, CX, CZ - CL / 2); stripe(CW, 0.09, CX, CZ + CL / 2);
    stripe(CW, 0.09, CX, CZ);                                          // 中线
    var mid = new T.Mesh(new T.TorusGeometry(1.7, 0.055, 6, 32), new T.MeshBasicMaterial({ color: 0xffffff }));
    mid.rotation.x = Math.PI / 2; mid.position.set(CX, 0.038, CZ); g.add(mid);   // 中圈
    // 两端罚球区
    [-1, 1].forEach(function (sd) {
      var z0 = CZ + sd * (CL / 2 - 1.7);
      stripe(4.9, 0.09, CX, z0 - sd * 1.7);
      stripe(0.09, 3.4, CX - 2.45, z0);
      stripe(0.09, 3.4, CX + 2.45, z0);
    });
    // 两个篮球架：篮板朝场地中心，立柱与伸臂在场外
    var hoops = [];
    [-1, 1].forEach(function (sd) {
      var h = new T.Group(); h.position.set(CX, 0, CZ + sd * (CL / 2 + 0.35)); g.add(h);
      var post = new T.Mesh(new T.CylinderGeometry(0.09, 0.12, 3.4, 10), mat(0x5b6b7a));
      post.position.set(0, 1.7, sd * 1.05); h.add(post);
      addBox(0.12, 0.12, 1.4, 0x5b6b7a, 0, 3.3, sd * 0.4, h);   // 伸臂
      var board = addBox(1.8, 1.05, 0.09, 0xf7f7ef, 0, 3.05, -sd * 0.12, h);
      addBox(0.6, 0.45, 0.02, 0xe74c3c, 0, 2.92, -sd * 0.18, h, true);  // 篮板方框
      var rim = new T.Mesh(new T.TorusGeometry(0.24, 0.032, 8, 20), new T.MeshBasicMaterial({ color: 0xe67e22 }));
      rim.rotation.x = Math.PI / 2; rim.position.set(0, 2.88, -sd * 0.42); h.add(rim);
      for (var i = 0; i < 8; i++) {                                   // 篮网
        var a = i * Math.PI / 4;
        var net = new T.Mesh(new T.CylinderGeometry(0.012, 0.012, 0.42, 5), mat(0xffffff));
        net.position.set(Math.cos(a) * 0.19, 2.66, -sd * 0.42 + Math.sin(a) * 0.19);
        net.rotation.z = Math.cos(a) * 0.22; net.rotation.x = Math.sin(a) * 0.22; h.add(net);
      }
      hoops.push({ group: h, board: board, rim: rim, side: sd });
    });
    return { group: g, base: base, track: track, court: court, hoops: hoops,
      cfg: { cx: CX, cz: CZ, halfL: HALF_L, r: R, lane: LANE, cw: CW, cl: CL,
             x1: CX - R, x2: CX + R, z1: CZ - HALF_L - R, z2: CZ + HALF_L + R } };
  })();

  // ===== 小卖部：在操场正对教室黑板墙的那面方向（-z 端外侧），不再夹在操场与办公室之间 =====
  shopGroup = (function () {
    var g = new T.Group(); g.position.set(26, 0, -24); scene.add(g);
    function add(w, h, d, col, x, y, z, basic) {
      // 双面材质：无屋顶的建筑里，站在屋内也能看见墙的内面，不会「透视」
      var m = new T.Mesh(new T.BoxGeometry(w, h, d),
        basic ? new T.MeshBasicMaterial({ color: col, side: T.DoubleSide })
              : new T.MeshLambertMaterial({ color: col, side: T.DoubleSide }));
      m.position.set(x, y, z); g.add(m); return m;
    }
    // 10(x) × 7(z) 的大房子，前墙朝 +z（朝操场），中间留 3.2 米门洞
    add(10, 0.06, 7, 0xd9c9a8, 0, 0.03, 0);               // 屋内地板（浅米色地砖）
    add(10, 3.6, 0.25, 0xf6e6c8, 0, 1.8, -3.5);          // 后墙
    add(0.25, 3.6, 7, 0xf6e6c8, -5, 1.8, 0);             // 西墙
    add(0.25, 3.6, 7, 0xf6e6c8, 5, 1.8, 0);              // 东墙
    add(3.4, 3.6, 0.25, 0xf6e6c8, -3.3, 1.8, 3.5);      // 前墙左段
    add(3.4, 3.6, 0.25, 0xf6e6c8, 3.3, 1.8, 3.5);       // 前墙右段
    add(3.2, 1.1, 0.25, 0xf6e6c8, 0, 3.05, 3.5);        // 门洞上方
    // 无屋顶：这个游戏的建筑统一设计成敞顶，从上方能直接看到屋内
    add(11, 0.6, 0.14, 0xe74c3c, 0, 3.4, 3.72);          // 门头招牌底
    var sign = label('小卖部', '#ffe6a0'); sign.position.set(0, 3.4, 3.85); sign.scale.set(3.2, 0.85, 1); g.add(sign);
    // 屋内货架（左右两侧），透过门洞能看见
    [-3.2, 3.2].forEach(function (sx, i) {
      add(1.3, 0.12, 4.2, 0xb4763f, sx, 0.9, -0.8);
      [0xe67e22, 0xf7d58a, 0x8fd9d0, 0xc9b0ea].forEach(function (col, j) {
        add(1.0, 0.4, 0.6, col, sx, 1.15, -2.4 + j * 1.05);
      });
    });
    // 收银台：放在建筑内部靠后墙，进门就能瞄到（不再摆在屋外）
    shopCounter = new T.Group(); shopCounter.position.set(26, 0, -25.6); scene.add(shopCounter);
    var ct = new T.Mesh(new T.BoxGeometry(3.0, 1.05, 1.0), mat(0xb4763f)); ct.position.y = 0.525; shopCounter.add(ct);
    var top = new T.Mesh(new T.BoxGeometry(3.3, 0.12, 1.25), mat(0xe8d3a9)); top.position.y = 1.11; shopCounter.add(top);
    var reg = new T.Mesh(new T.BoxGeometry(0.55, 0.38, 0.45), mat(0x4a86c0)); reg.position.set(-0.8, 1.36, 0); shopCounter.add(reg);
    var scr = new T.Mesh(new T.BoxGeometry(0.4, 0.22, 0.02), new T.MeshBasicMaterial({ color: 0x9fe8ff }));
    scr.position.set(-0.8, 1.43, 0.24); shopCounter.add(scr);
    var jar = new T.Mesh(new T.CylinderGeometry(0.2, 0.2, 0.45, 12), mat(0xf7d58a)); jar.position.set(1.0, 1.4, 0); shopCounter.add(jar);
    shopCounter.children.forEach(function (c) { c.userData.shopCounter = 1; });
    return g;
  })();
  // ===== 小卖部墙体碰撞（世界坐标）：只挡墙板，前墙中间留 3.2 米门洞让玩家进屋 =====
  SHOP_WALL_BOXES = [
    { x1: 21, x2: 31, z1: -27.625, z2: -27.375 },        // 后墙
    { x1: 20.875, x2: 21.125, z1: -27.5, z2: -20.5 },   // 西墙
    { x1: 30.875, x2: 31.125, z1: -27.5, z2: -20.5 },   // 东墙
    { x1: 21, x2: 24.4, z1: -20.625, z2: -20.375 },     // 前墙左段
    { x1: 27.6, x2: 31, z1: -20.625, z2: -20.375 }      // 前墙右段
  ];
  // 下水道：再往教室方向挪，离小卖部远一点、不再嵌进西墙/前墙角（准星按 E 翻找，无冷却）
  sewer = new T.Group(); sewer.position.set(16.8, 0, -19.4); scene.add(sewer);
  var cover = new T.Mesh(new T.CylinderGeometry(0.72, 0.72, 0.06, 20), mat(0x6b7178));
  cover.position.y = 0.035; sewer.add(cover);
  for (var si = -2; si <= 2; si++) {
    var bar = new T.Mesh(new T.BoxGeometry(0.09, 0.02, 1.15), new T.MeshBasicMaterial({ color: 0x30363b }));
    bar.position.set(si * 0.22, 0.075, 0); sewer.add(bar);
  }
  sewer.children.forEach(function (c) { c.userData.sewer = 1; });
  // 教室地板
  var floor = new T.Mesh(new T.PlaneGeometry(16, 20), mat(0xe8d9b5)); floor.rotation.x = -Math.PI / 2; floor.position.y = 0.01; scene.add(floor);
  // 墙
  // 加厚实墙：贴着墙看不到另一侧（只有门洞能通行/看见外面）
  box(16, 5, 0.6, 0xf3ead2, 0, 2.5, -10);   // 前墙 0.6 厚
  // 后墙：5 个柜子背后各有一块「隐藏门」，但门板/上方板/间隙柱/两端柱
  // 全部用与后墙相同的颜色 0xf3ead2、同厚 0.6、精确拼缝 —— 关着时就是一整面墙，看不出有门
  HD_X.forEach(function (cx, ci) {
    box(HD_W, 5 - HD_H, 0.6, WALL_COL, cx, (5 + HD_H) / 2, 10);  // 该柜位门洞上方板（从柜顶 2.4 补到墙顶 5）
    var pv = new T.Group(); pv.position.set(cx - HD_W / 2, 0, 10); scene.add(pv);
    var dm2 = new T.Mesh(new T.BoxGeometry(HD_W, HD_H, 0.6), mat(WALL_COL));
    dm2.position.set(HD_W / 2, HD_H / 2, 0); dm2.userData.hidden = 1; pv.add(dm2);
    hdPivots.push(pv);
    // 固定全透明瞄准靶：不随门板旋转，门开着时仍能「目视那面墙」把它推回去
    var aim = new T.Mesh(new T.PlaneGeometry(HD_W, HD_H),
      new T.MeshBasicMaterial({ color: WALL_COL, transparent: true, opacity: 0, side: T.DoubleSide }));
    aim.position.set(cx, HD_H / 2, 9.72); aim.userData.hiddenDoorIdx = ci; scene.add(aim);
    hdAims.push(aim);
  });
  // 柜位之间的间隙柱 + 两端柱：同色同厚补齐整面墙，柜侧与墙严丝合缝
  [[-4.5, 0.4], [-1.5, 0.4], [1.5, 0.4], [4.5, 0.4], [-7.65, 0.7], [7.65, 0.7]].forEach(function (a) {
    box(a[1], 5, 0.6, WALL_COL, a[0], 2.5, 10);
  });
  box(0.6, 5, 20, 0xeae0c4, -8, 2.5, 0);    // 左墙 0.6 厚
  box(0.6, 5, 1.5, 0xeae0c4, 8, 2.5, -9.25);   // 右墙（前门洞前）
  box(0.6, 5, 12.8, 0xeae0c4, 8, 2.5, -0.1);    // 右墙（两门之间）
  box(0.6, 5, 1.7, 0xeae0c4, 8, 2.5, 9.15);     // 右墙（后门洞后）
  box(0.6, 1.7, 2, 0xeae0c4, 8, 4.15, -7.5);   // 前门洞上方（补到门板顶，不留横向缝）
  box(0.6, 1.7, 2, 0xeae0c4, 8, 4.15, 7.3);     // 后门洞上方
  box(0.6, 0.3, 2, 0xeae0c4, 8, 3.45, -7.5);    // 前门板顶到上方板之间的封条
  box(0.6, 0.3, 2, 0xeae0c4, 8, 3.45, 7.3);     // 后门板顶到上方板之间的封条
  // 门洞侧壁（体现墙的厚度，且门洞两侧实心挡视线）
  [-8.5, -6.5, 6.3, 8.3].forEach(function (z) {
    box(0.6, 3.3, 0.12, 0xe5d9b9, 8, 1.65, z);
  });
  // 磨砂不透明窗：贴左墙也看不到室外
  [-6, -2, 2, 6].forEach(function (z) {
    box(0.08, 1.7, 2.4, 0xbfe4f5, -7.66, 2.9, z);
    box(0.1, 1.8, 0.09, 0xd9cba3, -7.62, 2.9, z);
  });
  // 日光灯
  [-6, -2, 2, 6].forEach(function (z) { box(0.5, 0.12, 3.2, 0xffffff, 0, 4.85, z); });
  // ===== 老师办公室（黑板那面墙隔壁，z < -10.3）=====
  var of = new T.Mesh(new T.PlaneGeometry(8.6, 7.6), mat(0xd9c7a3));
  of.rotation.x = -Math.PI / 2; of.position.set(0, 0.015, -13.95); scene.add(of);
  box(0.6, 5, 7.4, 0xeae0c4, -4.3, 2.5, -13.95);   // 办公室西侧墙
  box(0.6, 5, 7.4, 0xeae0c4, 4.3, 2.5, -13.95);    // 办公室东侧墙
  box(9.2, 1.7, 0.6, 0xeae0c4, 0, 4.15, OD.z);      // 办公室外侧墙门洞上方
  box(3.05, 5, 0.6, 0xeae0c4, -2.575, 2.5, OD.z);   // 办公室外侧墙左段
  box(3.05, 5, 0.6, 0xeae0c4, 2.575, 2.5, OD.z);    // 办公室外侧墙右段
  // 门洞侧壁：把 0.6 厚的墙洞两侧封成实心，从东/西侧斜看门也不会透视到室内
  [OD.x1, OD.x2].forEach(function (dx) {
    box(0.12, 3.3, 0.6, 0xe5d9b9, dx, 1.65, OD.z);
  });
  odPivot = new T.Group(); odPivot.position.set(OD.x1, 0, OD.z); scene.add(odPivot);
  // 门板与墙同厚（0.6）：关着时整个墙洞被填满，斜角也不会从门板边缘看穿办公室
  var odm = new T.Mesh(new T.BoxGeometry(2.2, 3.3, 0.6), mat(0x9c7346));
  odm.position.set(1.1, 1.65, 0); odm.userData.officeDoor = 1; odPivot.add(odm);
  // 办公桌 + 椅子 + 书架
  box(3.0, 0.12, 1.4, 0x8b5a2b, 0, 0.78, -14.1);
  [[-1.3,-13.5],[1.3,-13.5],[-1.3,-14.7],[1.3,-14.7]].forEach(function (p) { box(0.12, 0.72, 0.12, 0x6b4420, p[0], 0.36, p[1]); });
  box(0.9, 0.1, 0.9, 0x4a86c0, 0, 0.48, -15.6);
  box(0.9, 0.9, 0.1, 0x4a86c0, 0, 0.95, -16.0);
  box(0.7, 2.2, 0.4, 0x9c7346, -3.4, 1.1, -12.2);
  box(0.7, 2.2, 0.4, 0x9c7346, -3.4, 1.1, -15.4);
  box(0.6, 0.12, 2.4, 0xffffff, 0, 4.85, -14);
  // 墙角垃圾桶：办公室东侧墙(朝教室门方向)与教室安装黑板的前墙交汇的室外墙角 (约 4.6,-10.3)
  trashBin = new T.Group(); trashBin.position.set(5.35, 0, -11.05); scene.add(trashBin);
  var tBody = new T.Mesh(new T.CylinderGeometry(0.38, 0.32, 0.95, 16), mat(0x4b6b62));
  tBody.position.y = 0.48; trashBin.add(tBody);
  var tRim = new T.Mesh(new T.CylinderGeometry(0.40, 0.40, 0.07, 16), mat(0x324c46));
  tRim.position.y = 0.97; trashBin.add(tRim);
  var tLid = new T.Mesh(new T.CylinderGeometry(0.43, 0.40, 0.09, 16), mat(0x2e5148));
  tLid.position.set(0, 1.05, -0.06); tLid.rotation.x = -0.22; trashBin.add(tLid);
  var tTag = new T.Mesh(new T.BoxGeometry(0.28, 0.18, 0.02), mat(0xc0392b));
  tTag.position.set(0, 0.62, 0.34); trashBin.add(tTag);
  trashBin.children.forEach(function (c) { c.userData.trashBin = 1; });
  // 垃圾桶旁边的饮水机：准星对着按 E 给水杯灌水，5 秒灌满 1.5 升
  waterDispenser = new T.Group(); waterDispenser.position.set(5.35, 0, -12.45);
  // 正面（水龙头 / 接水托盘）朝教室门朝向的那一侧（东，+x）：局部 +z 绕 Y 转 90° → 世界 +x
  waterDispenser.rotation.y = Math.PI / 2;
  scene.add(waterDispenser);
  var dwBody = new T.Mesh(new T.BoxGeometry(0.72, 1.5, 0.6), mat(0xeaf3f8));
  dwBody.position.y = 0.75; waterDispenser.add(dwBody);
  var dwTank = new T.Mesh(new T.CylinderGeometry(0.26, 0.26, 0.62, 14), mat(0x7fc4e8));
  dwTank.position.y = 1.82; waterDispenser.add(dwTank);
  var dwTap = new T.Mesh(new T.BoxGeometry(0.2, 0.12, 0.22), mat(0x4a86c0));
  dwTap.position.set(0, 1.05, 0.38); waterDispenser.add(dwTap);
  var dwTray = new T.Mesh(new T.BoxGeometry(0.56, 0.06, 0.3), mat(0x9fb3c0));
  dwTray.position.set(0, 0.72, 0.4); waterDispenser.add(dwTray);
  waterDispenser.children.forEach(function (c) { c.userData.waterDispenser = 1; });
  // 办公桌上的游戏机：被没收后出现在这里，准星对着按 E 拿回（下课时舟土豆在里面拿不了）
  deskPad = new T.Group(); deskPad.position.set(0.35, 0.9, -14.05); scene.add(deskPad);
  var gpScreen = new T.Mesh(new T.BoxGeometry(0.62, 0.06, 0.36), mat(0x25272e)); gpScreen.position.y = 0.03; deskPad.add(gpScreen);
  var gpFace = new T.Mesh(new T.BoxGeometry(0.5, 0.01, 0.28), new T.MeshBasicMaterial({ color: 0x6fd3ff }));
  gpFace.position.y = 0.065; deskPad.add(gpFace); gpFace.userData.gamepadDesk = 1;
  // 与游戏机界面一致：官方霓虹配色「左蓝(#45b8ea)、右红(#ff5b6e)」。
  // 玩家从办公室门(z=-17.6)进来朝 +z 看办公桌，此时屏幕左 = 世界 +x，屏幕右 = 世界 -x，
  // 所以 +x 一侧必须是蓝、-x 一侧必须是红（之前正好写反，看起来左红右蓝）。
  [-1, 1].forEach(function (sd) {
    var jc = new T.Mesh(new T.BoxGeometry(0.13, 0.09, 0.36), mat(sd > 0 ? 0x45b8ea : 0xff5b6e));
    jc.position.set(sd * 0.38, 0.035, 0); deskPad.add(jc); jc.userData.gamepadDesk = 1;
  });
  deskPad.children.forEach(function (c) { c.userData.gamepadDesk = 1; });
  deskPad.visible = false;
  // 办公室办公桌上的粉笔盒：老师不在办公室时准星对着按 E 拿粉笔（可无限拿、可堆叠）
  chalkBox = new T.Group(); chalkBox.position.set(-0.85, 0.84, -14.05); scene.add(chalkBox);
  var cbTray = new T.Mesh(new T.BoxGeometry(0.5, 0.14, 0.34), mat(0xb4763f));
  cbTray.position.y = 0.07; chalkBox.add(cbTray);
  [-0.14, 0, 0.14].forEach(function (dx, i) {
    var ck = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 0.3, 10), mat(i === 1 ? 0xffe9a8 : 0xffffff));
    ck.rotation.z = Math.PI / 2; ck.position.set(dx, 0.19, 0); chalkBox.add(ck);
  });
  chalkBox.children.forEach(function (c) { c.userData.chalkBox = 1; });
  // 黑板：字母 + 当节课固定的 10 个家默词组（不含讲课全文）
  boardCanvas = document.createElement('canvas'); boardCanvas.width = 1024; boardCanvas.height = 420;
  boardTex = new T.CanvasTexture(boardCanvas);
  var board = new T.Mesh(new T.PlaneGeometry(11, 4.5), new T.MeshBasicMaterial({ map: boardTex }));
  // 前墙加厚到 0.6 后内表面在 z=-9.7；黑板必须挂在墙面前方，否则会被埋进墙里看不见
  board.position.set(0, 2.65, -9.62); scene.add(board);
  box(11.4, 0.14, 0.25, 0xb08d5a, 0, 0.35, -9.55);   // 粉笔槽也前移
  paperCanvas = document.createElement('canvas'); paperCanvas.width = 1024; paperCanvas.height = 1440;
  paperTex = new T.CanvasTexture(paperCanvas);
  paperMat = new T.MeshBasicMaterial({ map: paperTex, side: T.DoubleSide });
  drawPapers(); drawBoard();
  // 讲台
  box(3.4, 1.05, 1.25, 0xc79a63, 0, 0.53, -8.5);
  box(3.6, 0.1, 1.4, 0x9c7346, 0, 1.1, -8.5);
  // 后排柜子：由有厚度的板拼成的空心柜（左右/顶底/背板 + 可开合柜门）
  [-6, -3, 0, 3, 6].forEach(function (cx, ci) {
    var g = new T.Group(); scene.add(g);
    function panel(w, h, d, col, x, y, z, tag) {
      var m = new T.Mesh(new T.BoxGeometry(w, h, d), mat(col));
      m.position.set(x, y, z); m.userData.cab = ci; g.add(m); return m;
    }
    panel(0.14, 2.4, 0.9, 0xc9a46d, cx - 1.3, 1.2, 9.35);   // 左侧板（厚 0.14）
    panel(0.14, 2.4, 0.9, 0xc9a46d, cx + 1.3, 1.2, 9.35);   // 右侧板
    panel(2.6, 0.12, 0.9, 0xc9a46d, cx, 0.06, 9.35);        // 底板
    panel(2.6, 0.12, 0.9, 0xc9a46d, cx, 2.34, 9.35);        // 顶板
    var bp = null, joints = [];
    // 每个柜子背后都不放整块背板（那层木板会挡住墙），也不放背板遮光衬：
    // 柜内朝后直接看到与后墙同色的隐藏门板本体。
    // 两端各留一条「墙色」窄板（与门板/后墙同为 0xf3ead2），
    // 把柜子侧边和后墙洞边缘严丝合缝接起来：中间是大片墙、两侧是墙色收口
    [-1, 1].forEach(function (sd) {
      joints.push(panel(0.16, CAB_H, 0.12, WALL_COL, cx + sd * 1.22, CAB_H / 2, 9.76));
    });
    var dp = new T.Group(); dp.position.set(cx - 1.23, 1.2, 8.88); g.add(dp);
    var dm = new T.Mesh(new T.BoxGeometry(2.60, 2.40, 0.16), mat(0xd9b478));
    dm.position.set(1.23, 0, 0); dm.userData.cab = ci; dp.add(dm);   // 前柜门（全覆盖，厚 0.16，不留透视缝）
    // 柜门内侧遮光衬板：关门后从柜内也看不到教室
    var dl = new T.Mesh(new T.PlaneGeometry(2.58, 2.38), new T.MeshBasicMaterial({ color: 0x8a6a43, side: T.DoubleSide }));
    dl.position.set(1.23, 0, 0.085); dp.add(dl);   // 衬板贴在门板柜内侧（教室侧看到的是门板正面）
    var kn = new T.Mesh(new T.SphereGeometry(0.06, 8, 8), mat(0x5c4a2c));
    kn.position.set(2.3, 0, 0.09); dp.add(kn);
    // 柜内五面遮光内衬：贴着板内侧，保证从柜内任何角度都看不穿柜体
    [[2.52, 2.28, cx, 1.2, 9.665, 0, 0, 0], [0.86, 2.28, cx - 1.225, 1.2, 9.35, 0, Math.PI / 2, 0],
     [0.86, 2.28, cx + 1.225, 1.2, 9.35, 0, Math.PI / 2, 0], [2.52, 0.86, cx, 2.29, 9.35, Math.PI / 2, 0, 0],
     [2.52, 0.86, cx, 0.11, 9.35, Math.PI / 2, 0, 0]].forEach(function (a, li) {
      if (li === 0) return;   // 所有柜子都去掉背板遮光衬（也就是那层木板）
      var m = new T.Mesh(new T.PlaneGeometry(a[0], a[1]), new T.MeshBasicMaterial({ color: 0x8a6a43, side: T.DoubleSide }));
      m.position.set(a[2], a[3], a[4]); m.rotation.set(a[5], a[6], a[7]); g.add(m);
    });
    cabinets.push({ x: cx, group: g, panel: dm, pivot: dp, backPanel: bp, joints: joints, target: 0 });
  });
  rayCaster = new T.Raycaster(); rayCenter = new T.Vector2(0, 0);
  // 喷水水柱与命中水花（跟随相机每帧更新，不进存档）
  sprayFx = new T.Mesh(new T.CylinderGeometry(0.018, 0.032, 1, 6), new T.MeshBasicMaterial({ color: 0x7fc4e8, transparent: true, opacity: 0.78 }));
  sprayFx.visible = false; scene.add(sprayFx);
  splashFx = new T.Mesh(new T.SphereGeometry(0.13, 10, 8), new T.MeshBasicMaterial({ color: 0x9fddff, transparent: true, opacity: 0.8 }));
  splashFx.visible = false; scene.add(splashFx);
  splashPos = new T.Vector3();
  // 桌椅与座位
  var colors = [0xf2a0a0, 0x9ec9f0, 0xb9e0a0, 0xf7d58a, 0xc9b0ea, 0x8fd9d0, 0xf0b6d8, 0xb5c98e];
  SEATS.forEach(function (s, idx) {
    var desk = new T.Group(); desk.position.set(s.x, 0, s.z - 0.45); scene.add(desk);
    // 中国中学常见蓝色课桌椅
    var d1 = new T.Mesh(new T.BoxGeometry(1.55, 0.12, 0.85), mat(0x5b9bd5)); d1.position.y = 0.78; desk.add(d1);
    var d2 = new T.Mesh(new T.BoxGeometry(1.4, 0.62, 0.7), mat(0x4a86c0)); d2.position.y = 0.42; desk.add(d2);
    var ch = new T.Mesh(new T.BoxGeometry(0.85, 0.09, 0.7), mat(0x3f7fb8)); ch.position.set(0, 0.45, 0.85); desk.add(ch);
    var cb = new T.Mesh(new T.BoxGeometry(0.85, 0.65, 0.09), mat(0x366fa5)); cb.position.set(0, 0.78, 1.18); desk.add(cb);
    // 白色卷子：上课出现、下课消失，内容为这节课要讲的 8 篇阅读
    // 白色卷子平铺在蓝色桌面上（不翘起），抬 0.025 避免与桌面 z-fighting
    var paper = new T.Mesh(new T.PlaneGeometry(1.42, 0.80), paperMat);
    paper.rotation.x = -Math.PI / 2; paper.position.set(0, 0.865, 0.01); desk.add(paper);
    papers.push(paper);
    desk.traverse(function (o) { o.userData.desk = idx; });   // 准星对着同学课桌按 E 找零钱
    deskGroups.push(desk);
  });
  // 同学（40 人含主角）
  for (var i2 = 0; i2 < 40; i2++) {
    var grp = new T.Group();
    var isMe = (i2 === MY_SEAT);
    var col = isMe ? 0x4a90d9 : colors[i2 % colors.length];
    // 两套姿态：上课/考试回座 = 坐姿，下课走动/室外 = 站姿行走（避免「坐着飘」）
    var sitG = new T.Group(), standG = new T.Group();
    grp.add(sitG); grp.add(standG);
    function addHead(g, y, eyeY, eyeZ) {
      var h = new T.Mesh(new T.SphereGeometry(isMe ? 0.36 : 0.24, 14, 12), mat(isMe ? 0xffe0bd : 0xffe3c4));
      h.position.y = y; g.add(h);
      var el = new T.Mesh(new T.SphereGeometry(0.045, 8, 8), mat(0x30251c)), er = el.clone();
      el.position.set(-0.12, eyeY, eyeZ); er.position.set(0.12, eyeY, eyeZ);
      g.add(el); g.add(er);
    }
    // ---- 坐姿：躯干缩短、屁股落在椅面（椅面顶面 y≈0.495），不再是「站在椅背后」 ----
    if (isMe) { var sb = new T.Mesh(new T.SphereGeometry(0.46, 18, 14), mat(col)); sb.position.y = 0.82; }
    else { var sb = new T.Mesh(new T.CylinderGeometry(0.3, 0.34, 0.6, 10), mat(col)); sb.position.y = 0.80; }
    sitG.add(sb);
    // 两条坐着的腿：大腿朝脸方向（本地 +z）伸到桌下，小腿垂到地面
    [-1, 1].forEach(function (sd) {
      var thigh = new T.Mesh(new T.BoxGeometry(0.22, 0.16, 0.52), mat(0x39506b));
      thigh.position.set(sd * 0.16, 0.54, 0.26); sitG.add(thigh);
      var shin = new T.Mesh(new T.BoxGeometry(0.18, 0.46, 0.18), mat(0x39506b));
      shin.position.set(sd * 0.16, 0.27, 0.47); sitG.add(shin);
      var shoe = new T.Mesh(new T.BoxGeometry(0.2, 0.1, 0.3), mat(0x2b2b2b));
      shoe.position.set(sd * 0.16, 0.05, 0.55); sitG.add(shoe);
    });
    addHead(sitG, 1.34, isMe ? 1.40 : 1.39, isMe ? 0.32 : 0.27);
    // ---- 站姿：躯干拉长、两条腿垂直站地，走路时靠 m.position.y 上下颠 ----
    if (isMe) { var tb = new T.Mesh(new T.SphereGeometry(0.52, 18, 14), mat(col)); tb.position.y = 0.62; }
    else { var tb = new T.Mesh(new T.CylinderGeometry(0.3, 0.34, 0.8, 10), mat(col)); tb.position.y = 0.62; }
    standG.add(tb);
    // 每条腿挂在髋部枢轴上（y=0.5），走路时绕 x 轴前后摆，不再整条腿平移
    var legs = [];
    [-1, 1].forEach(function (sd) {
      var pivot = new T.Group(); pivot.position.set(sd * 0.16, 0.5, 0); standG.add(pivot);
      var leg = new T.Mesh(new T.BoxGeometry(0.18, 0.5, 0.18), mat(0x39506b));
      leg.position.set(0, -0.25, 0); pivot.add(leg);
      var shoe2 = new T.Mesh(new T.BoxGeometry(0.2, 0.1, 0.3), mat(0x2b2b2b));
      shoe2.position.set(0, -0.45, 0.06); pivot.add(shoe2);
      legs.push(pivot);
    });
    addHead(standG, isMe ? 1.22 : 1.25, isMe ? 1.28 : 1.30, isMe ? 0.34 : 0.27);
    standG.visible = false;
    if (isMe) { var sp = label('No.32', '#fff2b0'); sp.position.set(0, 2.0, 0); sp.scale.set(1.7, 0.48, 1); grp.add(sp); }
    var seat = SEATS[i2];
    // 椅面中心：课桌组在 s.z-0.45，椅子座面局部 z=0.85 → 世界 s.z+0.40；学生坐在这里而不是椅背后
    grp.position.set(seat.x, 0, seat.z + 0.40);
    grp.rotation.y = Math.PI;   // 本地 +z 是脸；转 180° 后朝 -z（黑板）
    scene.add(grp);
    var basketball = !isMe && (i2 % 4 === 2);
    var ball = null;
    if (basketball) {
      ball = new T.Mesh(new T.SphereGeometry(0.125, 14, 10), mat(0xe8792b));
      var seamA = new T.Mesh(new T.TorusGeometry(0.126, 0.008, 6, 24), mat(0x3a2415));
      seamA.rotation.x = Math.PI / 2; ball.add(seamA);
      var seamB = new T.Mesh(new T.TorusGeometry(0.126, 0.008, 6, 24), mat(0x3a2415));
      ball.add(seamB);
      ball.visible = false; scene.add(ball);
    }
    students.push({ mesh: grp, poseSit: sitG, poseStand: standG, legs: legs,
      seat: { x: seat.x, z: seat.z + 0.40 }, target: null, phase: rnd(0, 6), speed: rnd(1.3, 2.2),
      basketball: basketball, ball: ball, shootT: 0, shootCd: rnd(2.5, 7),
      shootSide: Math.random() < 0.5 ? -1 : 1 });
    if (isMe) playerMesh = grp;
  }
  // 土豆老师
  teacher = new T.Group(); teacher.position.set(-1.4, 0, -8.95); scene.add(teacher);
  var bodyT = new T.Mesh(new T.SphereGeometry(1, 20, 16), mat(0xc79a5b)); bodyT.scale.set(1.05, 1.35, 0.85); bodyT.position.y = 1.75; teacher.add(bodyT);
  [[-0.55, 2.3, 0.62], [0.6, 1.5, 0.7], [-0.3, 1.1, 0.8], [0.35, 2.7, 0.45]].forEach(function (p) {
    var e = new T.Mesh(new T.SphereGeometry(0.075, 8, 8), mat(0x8a6337)); e.position.set(p[0], p[1], p[2]); teacher.add(e);
  });
  [-0.34, 0.34].forEach(function (x) {
    var w = new T.Mesh(new T.SphereGeometry(0.2, 12, 10), mat(0xffffff)); w.position.set(x, 2.32, 0.79); teacher.add(w);
    var p = new T.Mesh(new T.SphereGeometry(0.09, 10, 8), mat(0x2b2118)); p.position.set(x, 2.32, 0.97); teacher.add(p);
    var ring = new T.Mesh(new T.TorusGeometry(0.24, 0.035, 8, 20), mat(0x4b3a28)); ring.position.set(x, 2.32, 0.93); teacher.add(ring);
  });
  mouth = new T.Mesh(new T.SphereGeometry(0.2, 12, 8), mat(0x5b3026)); mouth.position.set(0, 1.87, 0.83); mouth.scale.set(1, 0.3, 0.4); teacher.add(mouth);
  teacherArm = new T.Mesh(new T.CylinderGeometry(0.09, 0.09, 1.3, 8), mat(0xc79a5b)); teacherArm.position.set(1.05, 1.75, 0.3); teacherArm.rotation.z = -0.7; teacher.add(teacherArm);
  var stick = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 1.9, 8), mat(0x8b5a2b)); stick.position.set(1.65, 2.1, 0.35); stick.rotation.z = -0.35; teacher.add(stick);
  var tLabel = label('MR.POTATO', '#ffe6a0'); tLabel.position.set(0, 3.9, 0); teacher.add(tLabel);  // 随老师一起离场 / 闪现
  // 门
  function makeDoor(pz, dir) {
    var piv = new T.Group(); piv.position.set(8, 0, pz); scene.add(piv);
    var d = new T.Mesh(new T.BoxGeometry(0.16, 3.3, 1.95), mat(0xa9713e)); d.position.set(0, 1.65, 0.98); piv.add(d);
    var k = new T.Mesh(new T.SphereGeometry(0.09, 10, 8), mat(0xf2c14e)); k.position.set(-0.1, 1.6, 1.8); piv.add(k);
    var sign = label(dir === 1 ? 'FRONT' : 'BACK', '#ffe6a0'); sign.position.set(7.55, 3.75, pz + 0.98); sign.scale.set(1.1, 0.32, 1); scene.add(sign);
    return piv;
  }
  doorPivot = makeDoor(-8.5, 1);      // 前门
  doorPivot2 = makeDoor(6.3, -1);     // 后门（最后一排靠门侧，对齐排间过道）
  // 小黄本
  book = new T.Mesh(new T.BoxGeometry(0.55, 0.09, 0.75), mat(0xffd83d)); book.visible = false; scene.add(book);
  var bookLine = new T.Mesh(new T.BoxGeometry(0.56, 0.02, 0.04), mat(0x6aa3d0));
  // 室外点缀
  for (var t = 0; t < 12; t++) {
    var tx, tz, guard = 0;
    // 新增操场后重采样：树不落在胶囊形场地内（留 2.2 米余量），也不挡门到操场的通道
    do { tx = rnd(11, 38); tz = rnd(-20, 20); guard++; }
    while (guard < 300 && (inPlayground(tx, tz, 2.2) || (tx < 16.5 && Math.abs(tz) < 6) ||
      (tx < 18 && (Math.abs(tz + 8.5) < 3.2 || Math.abs(tz - 6.3) < 3.2)) ||   // 前后门朝东的直线走廊：不排成一排挡门
      (tx > 19 && tx < 33 && tz > -30 && tz < -18) ||
      (tx > 15 && tx < 19 && tz > -22 && tz < -17)));   // 别长进小卖部 / 下水道 / 进屋通道
    var tr = new T.Mesh(new T.CylinderGeometry(0.18, 0.24, 1.8, 8), mat(0x8a5a34)); tr.position.set(tx, 0.9, tz); scene.add(tr);
    var cr = new T.Mesh(new T.ConeGeometry(1.5, 3, 10), mat(0x5aa564)); cr.position.set(tx, 3.0, tz); scene.add(cr);
  }
  playerMesh.visible = false;   // 第一人称：不显示自己的模型
  camera.position.set(S.player.x, 1.58, S.player.z + 0.6);
  syncDoor(); syncPlayer(); syncPapers();
  addEventListener('resize', function () { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
  addEventListener('wheel', function (e) {
    // 卷子 / 试卷浮层打开时滚轮优先级最高：只滚白纸全文，不受面板状态影响，也不跳视野
    if (e.__sheetHandled) return;   // 浮层自身监听已处理，避免双倍滚动
    if (paperOpen()) {
      // 兜底：拦掉浏览器默认滚动后自己滚一次，无论鼠标落在白纸还是遮罩上都生效
      e.preventDefault();
      var sh = activeSheet();
      if (sh) sh.scrollTop += e.deltaY;
      return;
    }
    if (bagOpen()) return;
    if (S.paused || S.miniGame || document.querySelector('.panel.show')) return;
    S.fov = clamp(S.fov + Math.sign(e.deltaY) * 4, 45, 85);
  });
}
function syncPlayer() { if (playerMesh) playerMesh.position.set(S.player.x, 0, S.player.z); }
function syncDoor() {
  if (doorPivot) doorPivot.rotation.y = S.doorOpen ? -1.45 : 0;
  if (doorPivot2) doorPivot2.rotation.y = S.doorOpen ? 1.45 : 0;
}
// 门洞：前门 z≈-7.5、后门 z≈7.5；只有开门且正对门洞才能穿过右墙
function canPassDoor(z) { return S.doorOpen && ((z > -8.4 && z < -6.6) || (z > 6.35 && z < 8.3)); }
// 区域切换：教室 / 室外平地 / 老师办公室；S.outside 与之同步，离开教室即清柜内状态
function setZone(z) {
  S.outside = (z === 'outside');
  if (S.zone === z) return;
  S.zone = z;
  if (z !== 'classroom') {
    S.cabInside = -1; S.cabHidden = false; S.cabOpen = -1; S.cabLock = false; S.cabGrace = 0;
    syncCabinets();
  }
}
// 点若落进矩形（墙体膨胀区），按旧点最近的一侧推到墙外 0.25，杜绝穿墙透视
// 室外墙体都是 0.6 厚实心板：任何落在墙厚内的玩家/相机都按「远离室内」推到外表面之外，
// 防止嵌进墙里被背面剔除后透视到办公室/教室内部（门洞 |x|<1.1 不在墙段里，可正常通行）
var OUT_WALL_BOXES = [
  { x1: -4.6, x2: -4.0, z1: -17.65, z2: -10.25, axis: 'x', to: -4.85 },   // 办公室西侧墙
  { x1:  4.0, x2:  4.6, z1: -17.65, z2: -10.25, axis: 'x', to:  4.85 },   // 办公室东侧墙
  { x1: -4.6, x2: -1.1, z1: -17.9,  z2: -17.3,  axis: 'z', to: -18.15 },  // 办公室外墙左段
  { x1:  1.1, x2:  4.6, z1: -17.9,  z2: -17.3,  axis: 'z', to: -18.15 },  // 办公室外墙右段
  { x1: -8.0, x2:  8.0, z1: -10.3,  z2: -9.7,   axis: 'z', to: -10.55 }   // 教室前墙（黑板那面）
];
function pushOutOfficeWalls(x, z) {
  for (var pass = 0; pass < 4; pass++) {
    var hit = null;
    for (var i = 0; i < OUT_WALL_BOXES.length; i++) {
      var b = OUT_WALL_BOXES[i];
      if (x > b.x1 && x < b.x2 && z > b.z1 && z < b.z2) { hit = b; break; }
    }
    if (!hit) break;
    if (hit.axis === 'x') x = hit.to; else z = hit.to;
  }
  return { x: x, z: z };
}
function pushOutRect(nx, nz, ox, oz, x1, x2, z1, z2) {
  if (!(nx > x1 && nx < x2 && nz > z1 && nz < z2)) return { x: nx, z: nz };
  var dl = Math.abs(ox - (x1 - 0.25)), dr = Math.abs(ox - (x2 + 0.25)),
      dn = Math.abs(oz - (z1 - 0.25)), ds = Math.abs(oz - (z2 + 0.25));
  var m = Math.min(dl, dr, dn, ds);
  if (m === dl) return { x: x1 - 0.25, z: nz };
  if (m === dr) return { x: x2 + 0.25, z: nz };
  if (m === dn) return { x: nx, z: z1 - 0.25 };
  return { x: nx, z: z2 + 0.25 };
}
var deskPadLostState = null;
function syncDeskPad() {   // 每帧调用：只在 gamepadLost 变化时重绘背包，避免点击/丢弃时节点被替换
  var v = !!S.gamepadLost;
  if (deskPad) deskPad.visible = v;
  if (deskPadLostState !== v) { deskPadLostState = v; renderBag(); }
}
function syncHiddenDoor() {
  // 5 个柜子都已无背板/背板衬，门板与后墙同色无缝，显隐由 update3D 按 S.hiddenDoors 插值；
  // 这里只保留接口供 startGame / applyData / doDoor 调用
}
function teacherInClassroom() { return teacher && teacher.visible && teacher.position.z > -10.3 && teacher.position.z < 10.3 && Math.abs(teacher.position.x) < 8.3; }
function syncCabinets() {
  cabinets.forEach(function (c, i) { c.target = (S.cabOpen === i) ? 1.4 : 0; });
}
// 准星（屏幕中心）射线：对着柜子且距离够近才返回柜子编号
function aimedCabinet() {
  if (!rayCaster || S.paused || busyLike() ||
      document.querySelector('.panel.show')) return -1;
  rayCaster.setFromCamera(rayCenter, camera);
  var objs = []; cabinets.forEach(function (c) { objs.push(c.group); });
  var hits = rayCaster.intersectObjects(objs, true);
  for (var i = 0; i < hits.length; i++) {
    if (hits[i].distance > 4.6) return -1;
    var ci = hits[i].object.userData.cab;
    if (ci !== undefined) return ci;
  }
  return -1;
}
// 准星射线：命中指定对象（带 userData 标记）且距离够近才算「对着它」
function aimedThing(objs, maxD, key) {
  if (!rayCaster || S.paused || busyLike() || document.querySelector('.panel.show')) return false;
  rayCaster.setFromCamera(rayCenter, camera);
  var hits = rayCaster.intersectObjects(objs, true);
  for (var i = 0; i < hits.length; i++) {
    if (hits[i].distance > maxD) return false;
    if (hits[i].object.userData[key]) return true;
  }
  return false;
}
function aimedGamepad() { return !!(deskPad && deskPad.visible && aimedThing([deskPad], 4.6, 'gamepadDesk')); }
// 办公室办公桌上的粉笔盒：只在办公室内、准星命中时算目视
function aimedChalkBox() {
  return !!(chalkBox && S.zone === 'office' && aimedThing([chalkBox], 4.6, 'chalkBox'));
}
// 垃圾桶旁饮水机：只在室外、准星命中时算目视
function aimedWaterDispenser() {
  return !!(waterDispenser && S.zone === 'outside' && aimedThing([waterDispenser], 4.6, 'waterDispenser'));
}
// 垃圾桶与饮水机都在墙角：按射线「最近命中」决定 E 用途，避免站同一个位置互相抢焦点
function aimedOutsideTarget() {
  if (!rayCaster || S.paused || busyLike() || document.querySelector('.panel.show') || S.zone !== 'outside') return null;
  rayCaster.setFromCamera(rayCenter, camera);
  var objs = [];
  if (trashBin) objs.push(trashBin); if (waterDispenser) objs.push(waterDispenser);
  if (shopCounter) objs.push(shopCounter); if (sewer) objs.push(sewer);
  var hits = rayCaster.intersectObjects(objs, true);
  for (var i = 0; i < hits.length; i++) {
    if (hits[i].distance > 4.6) return null;
    if (hits[i].object.userData.waterDispenser) return 'dispenser';
    if (hits[i].object.userData.trashBin) return 'trash';
    if (hits[i].object.userData.shopCounter) return 'shop';
    if (hits[i].object.userData.sewer) return 'sewer';
  }
  return null;
}
// 同学的课桌：准星对着桌面（不是自己的座位）按 E 能摸到零钱
// 准星对着自己的课桌：按 E 什么也不做、一个提示也不弹
function aimedOwnDesk() {
  if (!rayCaster || S.paused || busyLike() || document.querySelector('.panel.show') || S.zone !== 'classroom') return false;
  rayCaster.setFromCamera(rayCenter, camera);
  var hits = rayCaster.intersectObjects(deskGroups, true);
  for (var i = 0; i < hits.length; i++) {
    if (hits[i].distance > 4.6) return false;
    if (hits[i].object.userData.desk === MY_SEAT) return true;
  }
  return false;
}
function aimedDesk() {
  if (!rayCaster || S.paused || busyLike() || document.querySelector('.panel.show') || S.zone !== 'classroom') return -1;
  if (S.period !== 'break') return -1;   // 只有下课能翻同学课桌；上课 / 考试一律不弹提示、按 E 无反应
  rayCaster.setFromCamera(rayCenter, camera);
  var hits = rayCaster.intersectObjects(deskGroups, true);
  for (var i = 0; i < hits.length; i++) {
    if (hits[i].distance > 4.6) return -1;
    var d = hits[i].object.userData.desk;
    if (d !== undefined && d !== MY_SEAT) return d;
  }
  return -1;
}
// 舟土豆下课走到办公室后 teacherOffice 才为真；上课闪现回讲台，办公室就没人了
function teacherInOffice() { return !!(S.teacherOffice && S.period === 'break' && teacher && teacher.visible); }
// 墙角垃圾桶：只在室外、准星对着桶身时算目视
function aimedTrash() {
  return !!(trashBin && S.zone === 'outside' && aimedThing([trashBin], 4.6, 'trashBin'));
}
// 柜位索引：x 落在哪个柜子背后（含隐藏门洞宽度）
function hiddenDoorIdxAt(x) {
  for (var ci = 0; ci < HD_X.length; ci++) if (Math.abs(x - HD_X[ci]) < HD_W / 2) return ci;
  return -1;
}
// 当前 x 是否正走在某扇「已打开」的隐藏门通道里，返回柜号
function hiddenPassIdx(nx) {
  var ci = hiddenDoorIdxAt(nx);
  return (ci >= 0 && S.hiddenDoors[ci]) ? ci : -1;
}
// 准星命中的是哪一扇隐藏门（返回柜号 ci 或 -1）
function aimedHiddenDoorIdx() {
  if (!hdPivots.length || !rayCaster || S.paused || busyLike() || document.querySelector('.panel.show')) return -1;
  // 只有两种视角能真正目视到柜后那面墙：柜内转身朝后 / 室外站在后墙外侧
  var inCab = (S.zone === 'classroom' && S.cabInside >= 0 &&
               Math.abs(S.player.x - cabinets[S.cabInside].x) < 1.05);
  var atBack = (S.zone === 'outside' && S.player.z > 10.3 && S.player.z < 15.5);
  if (!inCab && !atBack) return -1;
  rayCaster.setFromCamera(rayCenter, camera);
  var objs = hdPivots.concat(hdAims);
  var hits = rayCaster.intersectObjects(objs, true);
  for (var i = 0; i < hits.length; i++) {
    if (hits[i].distance > 4.6) return -1;
    var o = hits[i].object;
    if (o.userData.hiddenDoorIdx !== undefined) return o.userData.hiddenDoorIdx;  // 固定瞄准靶
    if (o.userData.hidden) {                                                       // 门板（挂在 pivot 下）
      var k = hdPivots.indexOf(o.parent);
      if (k >= 0) return k;
    }
  }
  return -1;
}
function aimedHiddenDoor() { return aimedHiddenDoorIdx() >= 0; }
function hiddenDoorHint() {
  var ci = aimedHiddenDoorIdx();
  var open = ci >= 0 && S.hiddenDoors[ci];
  return (open ? '把柜后那面墙推回去' : '推一推柜后那面墙') + '（上课也不会被发现）';
}
function nearOfficeDoor() { return S.zone !== 'classroom' && dist2(S.player.x, S.player.z, 0, OD.z) < 4.5; }
// 柜子有厚度：门关着挡人；只有打开的那一扇门内能走进柜子里
// 柜子由有厚度的板拼成：左右侧板 / 背板 / 可开合前柜门，逐块做 AABB 碰撞
// 前柜门打开时把自己从碰撞列表里移除，于是只剩「中间开口」能进出，
// 侧板、背板、相邻柜体始终挡人，不会从侧面或后面穿进柜子。
function cabinetBoxes(ci) {
  var cx = cabinets[ci].x;
  var b = [
    { x1: cx - 1.37, x2: cx - 1.23, z1: 8.90, z2: 9.80 },   // 左侧板（厚 0.14）
    { x1: cx + 1.23, x2: cx + 1.37, z1: 8.90, z2: 9.80 }    // 右侧板
  ];
  // 所有柜子都无背板碰撞：柜内朝后是墙/隐藏门，教室整体 z 夹取负责挡后墙
  if (S.cabOpen !== ci) b.push({ x1: cx - 1.30, x2: cx + 1.30, z1: 8.80, z2: 8.96 });  // 关闭的全覆盖前柜门（厚 0.16）
  return b;
}
function blockedByCabinet(nx, nz) {
  var R = 0.25;
  for (var ci = 0; ci < cabinets.length; ci++) {
    var bs = cabinetBoxes(ci);
    for (var j = 0; j < bs.length; j++) {
      var b = bs[j];
      if (nx > b.x1 - R && nx < b.x2 + R && nz > b.z1 - R && nz < b.z2 + R) return true;
    }
  }
  return false;
}
// 线段与膨胀矩形是否相交（Liang-Barsky slab）：一步跨过整块柜板时也要挡住，
// 否则 dt 较大或掉帧时玩家会「隧道穿透」柜门 / 侧板 / 背板。
function segHitsBox(x1, z1, x2, z2, b, R) {
  var minx = b.x1 - R, maxx = b.x2 + R, minz = b.z1 - R, maxz = b.z2 + R;
  var t0 = 0, t1 = 1, dx = x2 - x1, dz = z2 - z1;
  var pv = [-dx, dx, -dz, dz], qv = [x1 - minx, maxx - x1, z1 - minz, maxz - z1];
  for (var i = 0; i < 4; i++) {
    if (pv[i] === 0) { if (qv[i] < 0) return false; }
    else {
      var r = qv[i] / pv[i];
      if (pv[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return true;
}
function shopBlocksMove(x1, z1, x2, z2) {
  for (var i = 0; i < SHOP_WALL_BOXES.length; i++)
    if (segHitsBox(x1, z1, x2, z2, SHOP_WALL_BOXES[i], 0.25)) return true;
  return false;
}
function cabinetBlocksMove(x1, z1, x2, z2) {
  for (var ci = 0; ci < cabinets.length; ci++) {
    var bs = cabinetBoxes(ci);
    for (var j = 0; j < bs.length; j++) if (segHitsBox(x1, z1, x2, z2, bs[j], 0.25)) return true;
  }
  return false;
}
// 课桌椅碰撞箱：桌面 + 椅子，留出列间/排间过道；自己那套桌椅不挡（人正坐在那儿）
function blockedByDesk(nx, nz) {
  var R = 0.25;
  for (var i = 0; i < SEATS.length; i++) {
    if (i === MY_SEAT) continue;
    var s = SEATS[i];
    if (Math.abs(nx - s.x) < 0.78 + R && nz > s.z - 0.95 && nz < s.z + 0.5) return true;
  }
  return false;
}

/* ============================ 3D 每帧更新 ============================ */
function update3D(dt, t) {
  if (ballHitCd > 0) ballHitCd = Math.max(0, ballHitCd - dt);
  guardColaSrc();
  // 音频守护：以 lectureExpected() 为唯一权威判定，任何不该播讲课的状态
  // （考试监考 / 下课 / 抄家默 / 睡觉 / 暂停）都把主讲课音轨立刻收声，
  // 不依赖各处状态切换是否记得调用 syncLectureAudio()，且不动播放位置便于恢复时按进度续播
  if (lectureAudio && !lectureAudio.paused && !lectureExpected()) {
    try { lectureAudio.pause(); } catch (e) {}
  }
  // 主角
  if (playerMesh) { playerMesh.position.x += (S.player.x - playerMesh.position.x) * Math.min(1, dt * 14); playerMesh.position.z += (S.player.z - playerMesh.position.z) * Math.min(1, dt * 14); }
  cabinets.forEach(function (c) { c.pivot.rotation.y += (c.target - c.pivot.rotation.y) * Math.min(1, dt * 6); });
  hdPivots.forEach(function (pv, ci) { pv.rotation.y += ((S.hiddenDoors[ci] ? -1.45 : 0) - pv.rotation.y) * Math.min(1, dt * 6); });
  if (odPivot) odPivot.rotation.y += ((S.officeDoor ? -1.45 : 0) - odPivot.rotation.y) * Math.min(1, dt * 6);
  syncDeskPad();
  // 土豆老师：下课前门走出教室并消失；上课闪现回讲台
  if (teacher) {
    if (teacherWalk) {
      mouth.scale.y = 0.22;   // 下课走去办公室（或办公室里）全程闭嘴，不残留张开的嘴型
      if (teacherArm) teacherArm.rotation.z = -0.7;
      var tp = teacherWalk.path[0];
      var tdx = tp.x - teacher.position.x, tdz = tp.z - teacher.position.z, td = Math.hypot(tdx, tdz);
      if (td < 0.15) {
        teacher.position.x = tp.x; teacher.position.z = tp.z;
        teacherWalk.path.shift();
        if (!teacherWalk.path.length) { teacherWalk = null; S.teacherOffice = true; teacher.visible = true; }
      } else {
        var tk = Math.min(1, dt * 6.5 / td);   // 下课去办公室：走快点，别让路走不完
        teacher.position.x += tdx * tk; teacher.position.z += tdz * tk;
        teacher.rotation.y = Math.atan2(tdx, tdz);
      }
      teacher.position.y = Math.abs(Math.sin(t * 7)) * 0.05;
    } else if (teacher.visible) {
      // 只有上课讲话时嘴巴一张一合；考试监考 / 下课 / 睡觉 / 暂停一律闭嘴（固定 0.22 不动）
      mouth.scale.y = teacherSpeaking() ? (0.22 + 0.3 * Math.abs(Math.sin(t * 9))) : 0.22;
      teacher.rotation.z = Math.sin(t * 1.6) * 0.035;
      if (teacherArm) {
        if (teacherWipe > 0) { teacherWipe = Math.max(0, teacherWipe - dt);
          teacherArm.rotation.z = -0.7 - 1.3 * Math.min(1, teacherWipe / 0.25) + Math.sin(t * 15) * 0.11; }
        else teacherArm.rotation.z = -0.7;
      }
      teacher.position.y = Math.abs(Math.sin(t * 2.2)) * 0.06;
      if (teacherFlash > 0) { teacherFlash = Math.max(0, teacherFlash - dt); teacher.scale.setScalar(0.2 + 0.8 * (1 - teacherFlash / 0.5)); }
      else teacher.scale.setScalar(1);
    }
  }
  // 同学
  var walking = (S.period === 'break');
  students.forEach(function (st, i) {
    // 姿态切换：下课走动 / 室外站着 = 站姿，上课 / 考试回座 = 坐姿；主角同样切换（位置仍由 syncPlayer 管）
    if (st.poseSit && st.poseStand) {
      st.poseSit.visible = !walking; st.poseStand.visible = walking;
    }
    if (i === MY_SEAT) return;
    var m = st.mesh, tx, tz, sp = st.speed;
    if (walking) {
      if (!st.target || dist2(m.position.x, m.position.z, st.target.x, st.target.z) < 0.4) {
        // 同学也只能走门：先到门口，再进/出；门没开就只在室内转
        var gateZ = Math.random() < 0.5 ? -7.5 : 7.3;
        var outNow = m.position.x > 7.45;
        if (st.basketball) {
          var bc = playground.cfg;
          if (!outNow) st.target = S.doorOpen ? { x: 7.6, z: gateZ } : { x: rnd(-7, 7), z: rnd(-8, 8.5) };
          else st.target = { x: rnd(bc.cx - bc.cw / 2 + 1.2, bc.cx + bc.cw / 2 - 1.2),
                             z: rnd(-bc.cl / 2 + 2, bc.cl / 2 - 2) };
        }
        else if (outNow && Math.random() < 0.5) st.target = { x: 7.35, z: gateZ };
        else if (outNow) st.target = { x: rnd(9.5, 30), z: rnd(-16, 16) };
        else if (S.doorOpen && Math.random() < 0.55) st.target = { x: 7.6, z: gateZ };
        else st.target = { x: rnd(-7, 7), z: rnd(-8, 8.5) };
      }
      tx = st.target.x; tz = st.target.z;
    } else { tx = st.seat.x; tz = st.seat.z; sp = 3.2; }
    var dx = tx - m.position.x, dz = tz - m.position.z, d = Math.hypot(dx, dz);
    if (d > 0.06) {
      var k = Math.min(1, dt * sp / Math.max(d, 0.001));
      var nx2 = m.position.x + dx * k, nz2 = m.position.z + dz * k;
      // 同学也不能穿墙：跨越右墙必须在开着的前/后门洞内，否则先沿墙走到门洞
      if ((m.position.x <= 7.5 && nx2 > 7.5) || (m.position.x > 7.5 && nx2 < 7.5)) {
        if (!canPassDoor(nz2)) nx2 = m.position.x;
      }
      m.position.x = nx2; m.position.z = nz2;
      m.rotation.y = Math.atan2(dx, dz);
    }
    else if (!walking) m.rotation.y = Math.PI;   // 坐回座位后一律朝前看黑板
    m.position.y = walking ? Math.abs(Math.sin(t * 7 + st.phase)) * 0.08 : 0;
    // 走路动画：两条腿反相前后摆（相位与身体上下颠一致），站定 / 回座时归零
    if (st.legs) {
      var swing = (walking && d > 0.06) ? Math.sin(t * 7 + st.phase) * 0.55 : 0;
      st.legs[0].rotation.x = swing; st.legs[1].rotation.x = -swing;
    }
    if (st.ball) {
      var bc2 = playground.cfg;
      var onCourt = walking && m.position.x > bc2.x1 + 1 && m.position.x < bc2.x2 - 1 &&
                    Math.abs(m.position.z) < bc2.cl / 2 + 1;
      st.ball.visible = onCourt;
      if (onCourt) {
        var hx = m.position.x + Math.sin(m.rotation.y) * 0.42;
        var hz = m.position.z + Math.cos(m.rotation.y) * 0.42;
        if (st.shootT > 0) {
          st.shootT = Math.max(0, st.shootT - dt);
          var sp = 1 - st.shootT / 1.15;
          var hoopZ = bc2.cz + st.shootSide * (bc2.cl / 2 + 0.35) - st.shootSide * 0.42;
          st.ball.position.set(hx + (bc2.cx - hx) * sp,
                               1.25 + (2.88 - 1.25) * sp + Math.sin(sp * Math.PI) * 1.05,
                               hz + (hoopZ - hz) * sp);
          st.ball.rotation.x += dt * 6;
          if (st.shootT === 0) { st.shootSide = -st.shootSide; st.shootCd = rnd(4, 9); }
        } else {
          st.shootCd -= dt;
          if (st.shootCd <= 0) st.shootT = 1.15;
          st.ball.position.set(hx, 0.14 + Math.abs(Math.sin(t * 6 + st.phase)) * 0.72, hz);
          st.ball.rotation.x += dt * 5;
        }
        // 球在头顶以下、贴到主角身上就算被砸中；1.5 秒冷却，避免一颗球每帧连扣
        var bp = st.ball.position;
        if (ballHitCd <= 0 && dt > 0 && S.zone === 'outside' && !S.paused && !busyLike() &&
            S.phase !== 'menu' && S.phase !== 'gameover' &&
            bp.y < 1.9 && Math.hypot(bp.x - S.player.x, bp.z - S.player.z) < 0.62) {
          ballHitCd = 1.5;
          subtitle('🏀 哎哟，被飞来的篮球砸中了！生命值 −1', 3);
          toast('🏀 被篮球砸中 · 生命 −1');
          hp(-1);
        }
      }
    }
  });
  // 自动行走（抄家默剧情）
  if (autoWalk) {
    var p = autoWalk.path[0], m2 = playerMesh;
    var dx2 = p.x - S.player.x, dz2 = p.z - S.player.z, d2 = Math.hypot(dx2, dz2);
    if (d2 < 0.12) { S.player.x = p.x; S.player.z = p.z; autoWalk.path.shift(); if (!autoWalk.path.length) { var cb = autoWalk.done; autoWalk = null; if (cb) cb(); } }
    else { var k2 = Math.min(1, dt * 3.4 / d2); S.player.x += dx2 * k2; S.player.z += dz2 * k2; }
    if (m2) m2.rotation.y = Math.atan2(dx2, dz2);
    var want = Math.atan2(dx2, -dz2);
    var dif = Math.atan2(Math.sin(want - S.yaw), Math.cos(want - S.yaw));
    S.yaw += dif * Math.min(1, dt * 3.5);
  }
  // 扔小黄本
  if (throwBook) {
    throwBook.t += dt; var p2 = Math.min(1, throwBook.t / 1.25);
    book.position.set(throwBook.a.x + (throwBook.b.x - throwBook.a.x) * p2, 1.6 + Math.sin(Math.PI * p2) * 2.4,
      throwBook.a.z + (throwBook.b.z - throwBook.a.z) * p2);
    book.rotation.y += dt * 8; book.rotation.z += dt * 5;
    if (p2 >= 1) { book.visible = false; var cb2 = throwBook.done; throwBook = null; if (cb2) cb2(); }
  }
  // 走完剧情后视线自然转回讲台
  if (S.lookFront && !autoWalk) {
    var d0 = Math.atan2(Math.sin(-S.yaw), Math.cos(-S.yaw));
    S.yaw += d0 * Math.min(1, dt * 2.5);
    S.pitch += (0.06 - S.pitch) * Math.min(1, dt * 2.5);
    if (Math.abs(d0) < 0.01) S.lookFront = false;
  }
  // 第一人称相机：眼睛在主角头部，鼠标控制朝向
  var eyeOff = (autoWalk || S.busy || S.cabInside >= 0 || S.zone !== 'classroom') ? 0 : 0.6;   // 柜内/室外/办公室不后移
  var camX = S.player.x, camZ = S.player.z + eyeOff;
  // 在教室里贴着柜子时相机也不能穿进柜体：玩家在柜外就把视线挡在前柜门之外，
  // 否则 0.6 的后移会把相机送进柜内腔，看起来像柜子被透视了。
  // 室外时相机始终挡在 0.6 厚外墙的外表面之外，否则会嵌进墙体、从墙内把教室看个通透
  if (S.zone === 'outside') {
    var q1 = pushOutRect(camX, camZ, S.player.x, S.player.z, -8.55, 8.55, -10.55, 10.55);
    camX = q1.x; camZ = q1.z;
    var q2 = pushOutRect(camX, camZ, S.player.x, S.player.z, -4.85, 4.85, -18.15, -10.55);   // 办公室墙外表面之外，防嵌侧墙透视
    camX = q2.x; camZ = q2.z;
    var q3 = pushOutOfficeWalls(camX, camZ);   // 角落兜底：绝不留在墙厚内透视
    camX = q3.x; camZ = q3.z;
  }
  if (S.cabInside < 0 && S.zone === 'classroom') {
    for (var ci = 0; ci < cabinets.length; ci++) {
      var cx = cabinets[ci].x;
      // 停在柜门外足够远（距门板正面 0.25 > near），保证门板不被近裁剪面裁掉而露出柜内
      if (camX > cx - 1.42 && camX < cx + 1.42 && camZ > 8.55 && camZ < 9.82) { camZ = 8.55; break; }
    }
  }
  camera.position.x += (camX - camera.position.x) * Math.min(1, dt * 22);
  camera.position.y = 1.58 + S.jumpY;
  camera.position.z += (camZ - camera.position.z) * Math.min(1, dt * 22);
  if (camera.position.z > camZ) camera.position.z = camZ;   // 从柜内出来时立即拉回，避免插值滞后穿模
  if (S.zone === 'outside') {   // 出门瞬间立即把相机拉到墙外，不嵌墙、不透视
    var q3 = pushOutRect(camera.position.x, camera.position.z, camX, camZ, -8.55, 8.55, -10.55, 10.55);
    camera.position.x = q3.x; camera.position.z = q3.z;
    var q4 = pushOutRect(camera.position.x, camera.position.z, camX, camZ, -4.3, 4.3, -17.9, -10.3);
    camera.position.x = q4.x; camera.position.z = q4.z;
  }
  if (S.zone === 'classroom' && camera.position.x > 8.3) camera.position.x = camX;   // 进门瞬间立即把相机拉到室内
  if (camera.fov !== S.fov) { camera.fov = S.fov; camera.updateProjectionMatrix(); }
  if (S.exercise) { updateExercise(clock); renderer.render(scene, camera); return; }   // 锻炼动画期间用观赏镜头（仍需渲染）
  var cp = Math.cos(S.pitch);
  camera.lookAt(camera.position.x + Math.sin(S.yaw) * cp,
                camera.position.y + Math.sin(S.pitch),
                camera.position.z - Math.cos(S.yaw) * cp);
  updateSprayFx(dt);
  renderer.render(scene, camera);
}

/* ============================ 游戏流程 ============================ */
function startGame(skipIntro) {
  showPanel(null);
  S.phase = 'class'; S.period = 'class'; S.busy = false; S.minAcc = 0; S.miniGame = false; S.gamepadLost = false;
  S.bag = defaultBag(); S.sdCard = false; S.trashSearched = false; sdFs = null;
  S.water = 0; S.waterFill = null;
  S.cola = 0; S.colaMode = false; S.colaSrc = null; S.colaSeq = 0; syncSprayColor();
  S.deskSearched = []; S.trashPulls = 0;
  S.sheets = []; S.trashFound = []; S.pendingExamPaper = null; S.sheetSeq = 0; closeSheetView();
  renderBag(); syncSdEnter(); closeBag(); closeSDView();
  if ($('miniLayer')) { $('miniLayer').classList.remove('show'); $('miniFrame').src = 'about:blank'; }
  S.quizFired = []; S.quizPlan = makeQuizPlan(); S.lessonPlan = makeLessonPlan(); S.pendingQuiz = false; S.pendingBreak = false;
  setZone('classroom'); S.hiddenDoors = [false, false, false, false, false]; S.officeDoor = false; S.teacherOffice = false; S.officeSleep = false; syncHiddenDoor(); syncDeskPad();
  S.lectureCount = 0; S.examNo = 0; S.examPaper = null; S.examScorePending = null; S.pendingExamPaper = null;
  S.peerScores = makeInitialPeerScores();   // 开局即随机好全班其他同学的分数（含一位 100 分）
  S.recentPlans = [S.lessonPlan.slice()];
  S.sleepiness = 0; S.knownProgress = null;
  S.cabOpen = -1; S.cabInside = -1; S.cabHidden = false; S.cabLock = false; syncCabinets();
  syncPlayer(); syncDoor(); drawBoard(); syncPapers(); fadeToBlack(false);
  updateHUD();
  syncLectureAudio(true);
  if (!skipIntro) { subtitle('舟土豆：同学们好，今天讲评阅读理解题！' + (S.audioOn ? '（讲课为预制音频）' : '（当前静音）'), 5); toast('第 1 节课开始 · 40 分钟'); }
}
function gameMinute() {
  if (S.phase === 'gameover' || S.phase === 'menu' || S.phase === 'pause') return;
  if (!S.exhausted) hp(0.6);                    // 生命值自然恢复（力竭时暂停，保证每秒 −3 净扣血）
  if (!S.exhausted) stamina(S.miniGame ? 3 : 0.6);   // 体力随时间恢复；玩游戏机时恢复更快（+3 / 游戏分钟，静默）
  if (S.miniGame) happy(5);                          // 玩游戏机高速涨开心值：+5 / 游戏分钟（静默，无提示）
  if (S.focus && !S.miniGame && !S.exhausted) { stamina(-1); if (S.phase === 'gameover') return; }   // 力竭时无法再专注听课，暂停该扣减   // 专注每分钟 -1 体力（玩游戏机时也没法同时专注听课）
  if (S.cabHidden && !S.miniGame) { stamina(-1); if (S.phase === 'gameover') return; }  // 躲柜子里空间狭小，每分钟 -1 体力（玩游戏机时不扣）
  // 困意：仅上课期间（非抄家默 / 非睡觉 / 非下课）每分钟 +1，到 10 撑不住自动入睡
  if (S.period === 'class' && S.phase !== 'copy' && S.phase !== 'sleep') {
    S.sleepiness = Math.min(10, S.sleepiness + 1);
    if (S.sleepiness >= 10) {
      S.sleepiness = 0; S.minAcc = 0;
      if (S.phase === 'quiz') { showPanel(null); S.phase = 'class'; }
      updateHUD();
      doSleep(false, true);   // 困到睡着：不会更开心、不会被老师点名
      return;
    }
  }
  if (S.knockCD > 0) S.knockCD--;
  if (S.outsideCD > 0) S.outsideCD--;
  if (S.period === 'exam') {
    // 考试 40 分钟：不点名、不推进讲课、不涨困意；时间照常流逝，铃响收卷
    S.minutesLeft = Math.max(0, S.minutesLeft - 1);
    drawBoard(); drawPapers();   // 考试黑板/课桌卷子的「剩余考试时间」随计时动态变化
    if (S.minutesLeft <= 0) { finishExam(); return; }
    updateHUD(); return;
  }
  if (S.period === 'class') {
    S.minutesLeft = Math.max(0, S.minutesLeft - 1);
    var elapsed = 40 - S.minutesLeft;
    if (elapsed % 5 === 0 && elapsed > 0 && S.phase !== 'quiz' && S.phase !== 'copy') {
      S.progress = S.progress % 8 + 1;
      syncLectureAudio(true);   // 讲到下一篇：换到该篇开头（睡觉/抄写/暂停时自动不播）
      drawBoard();   // 黑板换成现在讲的这一篇
      if (S.focus) {
        S.knownProgress = S.progress;   // 讲到下一篇，专注的玩家这时才知道篇号
        subtitle('🔔 舟土豆讲到下一篇了：现在是第 ' + S.progress + ' 篇（专注中才听得见）', 4);
      }
      updateHUD();
    }
    if (S.quizPlan.indexOf(elapsed) >= 0 && S.quizFired.indexOf(elapsed) < 0) {
      S.quizFired.push(elapsed);
      if (S.phase === 'class' && !S.cabHidden) { triggerQuiz(); return; }   // 躲在柜里老师看不到，不点名
      // 睡觉 / 抄家默期间错过的点名直接跳过，不再补问（保持「时不时」）
    }
    if (S.minutesLeft <= 0) {
      if (S.phase === 'sleep' || S.phase === 'quiz') {
        showPanel(null); S.phase = 'class';
        toast('🔔 下课铃响了，快醒醒！');
      }
      if (busyLike()) { S.pendingBreak = true; } else { startBreak(); }
      return;
    }
  } else {
    S.breakLeft = Math.max(0, S.breakLeft - 1);
    if (S.breakLeft <= 0) { if (busyLike()) S.pendingBreak = true; else startClass(); return; }
  }
  if (S.pendingBreak && !busyLike()) {
    S.pendingBreak = false;
    if (S.period === 'class' && S.minutesLeft <= 0) startBreak();
    else if (S.period === 'break' && S.breakLeft <= 0) startClass();
  }
  updateHUD();
}
function startBreak() {
  if (S.period === 'class') S.lectureCount++;   // 每上完两节正常课 → 下一次上课改考试
  if (S.miniGame) closeMiniGame();   // 下课铃：收起游戏机
  if (paperOpen()) closePaperView();
  if (lectureAudio) { try { lectureAudio.pause(); } catch (e) {} }
  S.sleepFast = null; showPanel(null); fadeToBlack(false);
  S.busy = false; autoWalk = null; throwBook = null; book.visible = false; S.typed = '';
  // 下课铃：若一直待在办公室（含在办公室一键睡到下课），舟土豆推门进来把人赶出去，生命 −10
  if (S.zone === 'office' || S.officeSleep) {
    hp(-10);
    setZone('outside'); S.player.x = 0; S.player.z = -18.35; S.yaw = Math.PI; S.pitch = 0.06;
    syncPlayer();
    subtitle('🥔 舟土豆推门进办公室：「下课了还待在这儿？」把圆二船赶了出去，生命值 −10', 6);
    toast('被舟土豆赶出办公室 · 生命 −10');
  }
  S.officeSleep = false;
  // 舟土豆顺手开门，从前门走出教室，绕到黑板墙隔壁的办公室里待着（上课再闪现回讲台）
  S.doorOpen = true; syncDoor();
  S.teacherOffice = false;
  if (teacher) {
    teacher.visible = true; teacher.scale.setScalar(1); teacherFlash = 0;
    teacher.position.set(-1.4, 0, -8.95); teacher.rotation.y = 0;
    teacherWalk = { path: [{ x: 6.9, z: -7.5 }, { x: 10.5, z: -7.5 }, { x: 10.5, z: -19 },
                            { x: 0, z: -19 }, { x: 0, z: -17.9 },
                            { x: OFFICE_TEACHER.x, z: OFFICE_TEACHER.z }] };
  }
  S.focus = false; S.sleepiness = 0; S.knownProgress = null; stamina(8);   // 下课清零困意，体力略恢复
  S.period = 'break'; S.phase = 'break'; S.breakLeft = BREAK_MIN; S.pendingBreak = false;
  S.deskSearched = [];   // 下课：同学课桌的翻找冷却全部恢复
  syncLectureAudio();   // 下课：主音频收起，等下一节课再按进度播放
  syncPapers();   // 下课收走桌上的白色卷子
  play('bell'); setTimeout(function () { play('bellnote'); }, 1400);
  subtitle('🔔 下课铃响了！舟土豆从前门走出去，到黑板墙隔壁的老师办公室里待着；前后两扇门都能走（门口按 E），外面是平地。', 6);
  toast('下课！去外面走动 开心值 +2');
  updateHUD(); autoSave();
}
function startClass() {
  // 考试模式：每上两节课后的下一个 40 分钟时段改为考试（考试后的第一节课先公布分数，不接连考试）
  if (S.examOn && S.lectureCount >= 2 && !S.examScorePending) return startExam();
  var wasPlaying = S.miniGame, lostAtBell = S.miniGame && !S.cabHidden;
  if (S.miniGame) closeMiniGame();   // 上课铃兜底：收起游戏机
  if (paperOpen()) closePaperView();
  S.period = 'class'; S.phase = 'class'; S.classNo++; S.minutesLeft = 40; S.progress = 1;
  S.trashPulls = 0;   // 上课：垃圾桶 20 次上限恢复
  S.quizFired = []; S.quizPlan = makeQuizPlan(); S.lessonPlan = makeLessonPlan(); S.pendingBreak = false; S.doorOpen = false; S.focus = false;
  S.recentPlans.push(S.lessonPlan.slice());
  if (S.recentPlans.length > 2) S.recentPlans.shift();   // 最近两节课的 8+8 篇，供考试出题
  S.sleepiness = 0; S.knownProgress = null; syncDoor(); drawBoard(); syncPapers();   // 上课摆出白色卷子（新抽的 8 篇全文）
  // 上课铃响：全班 39 名同学（包括在室外平地游荡的）一律传送回自己座位，朝前看黑板
  students.forEach(function (st, i) {
    if (i === MY_SEAT) return;
    st.mesh.position.set(st.seat.x, 0, st.seat.z);
    st.mesh.rotation.y = Math.PI; st.target = null;
    if (st.ball) { st.ball.visible = false; st.shootT = 0; st.shootCd = rnd(3, 8); }
  });
  var hiddenAtClass = S.cabHidden;   // 躲在柜子里上课：不被传送，只能等老师离开
  if (!hiddenAtClass) { S.cabOpen = -1; S.cabInside = -1; S.cabHidden = false; S.cabLock = false; syncCabinets(); }
  // ✨ 舟土豆闪现回讲台
  S.exercise = null; exArms.forEach(function (a) { if (playerMesh) playerMesh.remove(a); }); exArms = [];
  if (playerMesh) playerMesh.visible = false;   // 上课强行结束锻炼
  teacherWalk = null; teacherFlash = 0.5; S.teacherOffice = false;
  if (teacher) { teacher.visible = true; teacher.position.set(-1.4, 0, -8.95); teacher.rotation.y = 0; teacher.scale.setScalar(0.2); }
  // 玩家强制传送到最后一排座位，关门、收掉一切剧情动画
  autoWalk = null; throwBook = null; book.visible = false; S.busy = false; S.typed = '';
  S.sleepFast = null; S.jumpY = 0; S.jumpV = 0;
  if (!hiddenAtClass) {
    S.lookFront = false;
    setZone('classroom'); S.player.x = SEATS[MY_SEAT].x; S.player.z = SEATS[MY_SEAT].z;
    S.yaw = 0; S.pitch = 0.06; syncPlayer();
    if (camera) camera.position.set(S.player.x, 1.58, S.player.z + 0.6);
  }
  // hiddenAtClass：保留 S.cabInside / cabHidden / 玩家坐标 / 视线 / 相机 / zone，一律不传送

  play('goback'); syncLectureAudio(true);   // 上课：从本节课第 1 篇开头播
  if (hiddenAtClass) {
    subtitle('✨ 上课了！舟土豆闪现回讲台。你躲在柜子里没被传送——按 Z 一键睡到下课，或推开柜后那面墙走暗道；自己出来会被丢家默本。', 6);
    toast('📦 躲柜中 · 等下课老师离开');
  } else {
    subtitle('✨ 上课了！舟土豆闪现回讲台，圆二船被强制传送回最后一排座位。', 5); toast('第 ' + S.classNo + ' 节课开始');
  }
  if (wasPlaying && lostAtBell) {
    S.gamepadLost = true;   // 下课玩到上课铃，等于「上课的时候玩」，舟土豆没收
    subtitle('🥔 舟土豆：上课铃响了还在玩游戏机？没收了，以后不能再玩！', 5);
    toast('🎮 上课玩到铃响，游戏机被没收');
  } else if (wasPlaying && hiddenAtClass) {
    subtitle('✨ 上课了！你躲在柜子里继续玩，舟土豆看不见；柜里不掉体力，但课堂时间照常走。', 5);
  }
  if (S.examScorePending) {   // 考试结束后的第一节课：弹出分数列表，并拿到自己那张完成的试卷
    var sp = S.examScorePending; S.examScorePending = null; showScorePanel(sp);
    if (sp.sheet) {
      addSheet(sp.sheet);
      subtitle('📄 舟土豆发回了上次考试的试卷（' + sp.score + ' 分）。按 B 打开背包可以查看，也可以丢弃。', 6);
      toast('📄 获得自己完成的试卷 · ' + sp.score + ' 分');
    }
  }
  updateHUD(); autoSave();
}

/* ============================ 考试（官方启动器开关，默认关闭） ============================ */
function startExam() {
  if (S.miniGame) closeMiniGame();
  closePaperView();
  if (lectureAudio) { try { lectureAudio.pause(); } catch (e) {} }
  S.examNo++;
  S.trashPulls = 0;   // 考试时段同样恢复垃圾桶上限
  // 第一次考试用开局随机好的分数；之后每次考试都在上一次分数上 ±5 波动
  S.peerScores = (S.examNo === 1) ? ensurePeerScores() : evolvePeerScores(S.peerScores);
  S.period = 'exam'; S.phase = 'exam'; S.minutesLeft = 40; S.minAcc = 0;
  syncLectureAudio();   // 考试：主音频暂停（试卷界面本身不影响声音）
  S.quizFired = []; S.pendingQuiz = false; S.pendingBreak = false; S.doorOpen = false; S.focus = false;
  S.sleepiness = 0; S.knownProgress = null; S.sleepFast = null; S.busy = false; S.typed = '';
  S.jumpY = 0; S.jumpV = 0; syncDoor();
  S.examPaper = S.pendingExamPaper || makeExamPaper();   // 考试前下课若已翻到满分卷，题目就是那张卷子的题目
  S.pendingExamPaper = null;
  S.lectureCount = 0; S.recentPlans = [];
  S.cabOpen = -1; S.cabInside = -1; S.cabHidden = false; S.cabLock = false; syncCabinets();
  autoWalk = null; throwBook = null; book.visible = false;
  S.exercise = null; exArms.forEach(function (a) { if (playerMesh) playerMesh.remove(a); }); exArms = [];
  if (playerMesh) playerMesh.visible = false;
  students.forEach(function (st, i) {
    if (i === MY_SEAT) return;
    st.mesh.position.set(st.seat.x, 0, st.seat.z);
    st.mesh.rotation.y = Math.PI; st.target = null;
    if (st.ball) { st.ball.visible = false; st.shootT = 0; st.shootCd = rnd(3, 8); }
  });
  teacherWalk = null; teacherFlash = 0.5; S.teacherOffice = false;
  if (teacher) { teacher.visible = true; teacher.position.set(-1.4, 0, -8.95); teacher.rotation.y = 0; teacher.scale.setScalar(0.2); }
  S.lookFront = false; setZone('classroom');
  S.player.x = SEATS[MY_SEAT].x; S.player.z = SEATS[MY_SEAT].z;
  S.yaw = 0; S.pitch = 0.06; syncPlayer();
  if (camera) camera.position.set(S.player.x, 1.58, S.player.z + 0.6);
  drawBoard(); drawPapers(); syncPapers();
  play('bell');
  showExamPaper();     // 自动摊开试卷：鼠标自由、滚轮滚全文、不锁指针
  subtitle('📝 考试开始！40 分钟，试卷涵盖前两节课的 16 篇阅读，抽 10 篇出选择题。点击选项作答，点「交卷」锁定答案；按 V 收起 / 摊开试卷。', 9);
  toast('📝 第 ' + S.examNo + ' 次考试 · 40 分钟');
  updateHUD(); autoSave();
}
function genStudentScore() {
  var r = Math.random() * 100;
  if (r < 50) return Math.round(70 + Math.random() * 10);   // 70~80 高概率
  if (r < 75) return Math.round(60 + Math.random() * 10);   // 60~70 中等概率
  if (r < 85) return Math.round(40 + Math.random() * 10);   // 40~50 较低概率
  if (r < 93) return Math.round(90 + Math.random() * 10);   // 90~100 低概率
  return Math.round(Math.random() * 40);                    // 40~0 低概率
}
function peerCount() { return Math.max(1, (students && students.length ? students.length : 40) - 1); }
function validPeerScores(a) {
  return Array.isArray(a) && a.length === peerCount() &&
    a.every(function (v) { return isFinite(+v) && +v >= 0 && +v <= 100; }) &&
    a.some(function (v) { return +v === 100; });   // 每次必须有一个 100 分的同学
}
// 游戏开始就把全班其他同学的分数随机好（分布同 genStudentScore，强制一位 100 分）
function makeInitialPeerScores() {
  var a = [], n = peerCount();
  for (var i = 0; i < n; i++) a.push(clamp(genStudentScore(), 0, 100));
  a[Math.floor(Math.random() * n)] = 100;
  return a;
}
// 以后每次考试：每个同学的分数在上一次基础上随机变化，区间 ±5（整数、夹在 0~100），
// 并继续保持「必有一位 100 分同学」——把上一次那位 100 分同学拉回 100（差 0，仍在 ±5 内）
function evolvePeerScores(prev) {
  var a = validPeerScores(prev) ? prev : makeInitialPeerScores();
  var oldFull = a.indexOf(100);
  var out = a.map(function (v) { return clamp(Math.round(+v + Math.floor(Math.random() * 11) - 5), 0, 100); });
  if (out.indexOf(100) < 0) out[oldFull < 0 ? 0 : oldFull] = 100;
  return out;
}
function ensurePeerScores() {
  if (!validPeerScores(S.peerScores)) S.peerScores = makeInitialPeerScores();
  return S.peerScores;
}
function makeScoreList(score) {
  // 同学分数在「游戏开始」就随机好，之后每次考试只是上一次 ±5 波动，不再重抽
  var ps = ensurePeerScores(), list = [];
  for (var i = 0; i < ps.length; i++) list.push({ name: '同学 ' + (i + 1) + ' 号', score: clamp(Math.round(ps[i]), 0, 100), me: false });
  list.push({ name: '圆二船（我）', score: clamp(score, 0, 100), me: true });
  list.sort(function (a, b) { return b.score - a.score; });
  return { score: score, list: list };
}
function finishExam() {
  var ep = S.examPaper || makeExamPaper();
  var correct = ep.qs.filter(function (q) { return q.pick === q.answer; }).length;
  var score = Math.round(correct * 100 / ep.qs.length);
  ep.submitted = true; ep.score = score;
  S.examScorePending = makeScoreList(score);
  S.examScorePending.sheet = { kind: 'mine', examNo: S.examNo, score: score,
    qs: ep.qs.map(function (q) { return { n: +q.n, answer: +q.answer, pick: +q.pick }; }) };   // 考试后上课发回自己的完成试卷
  S.examPaper = null;
  closePaperView();
  toast('🔔 收卷！本次 ' + score + ' 分（' + correct + '/' + ep.qs.length + ' 题），下一节课公布分数');
  startBreak();
}
function showScorePanel(p) {
  $('scoreTitle').textContent = '📊 第 ' + S.examNo + ' 次考试 · 分数列表';
  $('scoreSub').textContent = '我的得分：' + p.score + ' 分 · 全班 ' + p.list.length + ' 人';
  $('scoreList').innerHTML = p.list.map(function (o, i) {
    return '<div class="score-row' + (o.me ? ' me' : '') + (o.score === 100 ? ' full' : '') + '">' +
      '<span class="rank">' + (i + 1) + '</span><span class="sname">' + o.name + '</span>' +
      '<b>' + o.score + '</b><span class="sbar"><i style="width:' + o.score + '%"></i></span></div>';
  }).join('');
  showPanel('scorePanel');
  subtitle('📊 舟土豆公布了上次考试的分数，圆二船 ' + p.score + ' 分。', 6);
}
function triggerQuiz() {
  if (S.period === 'exam') return;   // 考试期间绝不点名提问
  if (S.miniGame) closeMiniGame();   // 被点名：先收起游戏机再弹提问面板
  if (paperOpen()) closePaperView();
  if (S.phase === 'copy' || S.busy) return;   // 抄家默期间不再收到新问题
  if (busyLike() || S.phase !== 'class' || S.period !== 'class') { S.pendingQuiz = true; return; }
  S.pendingQuiz = false; S.phase = 'quiz'; S.stats.quizzes++; updateHUD();
  play('ask'); subtitle('🥔 舟土豆：今天是3月2号，那就叫一个32号吧！', 4);
  setTimeout(function () { if (S.phase === 'quiz') { play('quiz'); $('quizInput').value = ''; showPanel('quizPanel'); $('quizInput').focus(); } }, 900);
}
function answerQuiz(raw) {
  if (S.phase !== 'quiz') return;
  var v = String(raw || '').trim();
  showPanel(null);
  var ok = /^\d+$/.test(v) && parseInt(v, 10) === S.progress;   // 回答「讲到了第几篇」
  S.phase = 'class';
  if (ok) {
    S.stats.correct++; happy(1); play('correct');
    subtitle('✅ 回答正确！舟土豆：很好，请坐。开心值 +1', 4); toast('开心值 +1');
  } else {
    play('wrong'); subtitle('❌ 回答错了！舟土豆扔来一本小黄本……', 4);
    toast('答错了，要抄家默！');
    startCopy('quiz'); return;
  }
  autoSave();
}
// 上课期间从柜子里出来：自动传送回最后一排座位（和上课铃一样的强制回座）
function teleportToSeat() {
  S.cabOpen = -1; S.cabInside = -1; S.cabHidden = false; S.cabLock = false; S.cabGrace = 0;
  syncCabinets();
  S.lookFront = false; S.awayTime = 0;
  setZone('classroom'); S.player.x = SEATS[MY_SEAT].x; S.player.z = SEATS[MY_SEAT].z;
  S.yaw = 0; S.pitch = 0.06; S.jumpY = 0; S.jumpV = 0;
  syncPlayer();
  if (camera) camera.position.set(S.player.x, 1.58, S.player.z + 0.6);
}
function teacherCatch(text) {
  if (S.busy || S.phase === 'gameover') return;
  subtitle('👀 舟土豆：' + text, 4); toast('被舟土豆抓到，抄家默！');
  startCopy('caught');
}
function teacherGone() { return S.period === 'break'; }   // 下课铃一响舟土豆就去办公室，柜里出来不再被抓
function startCopy(reason) {
  if (S.miniGame) closeMiniGame();   // 被罚抄：先收起游戏机
  if (paperOpen()) closePaperView();
  if (S.busy || S.phase === 'gameover') return;
  if (reason === 'fall') { play('fall'); hp(-10); if (S.phase === 'gameover') return; S.stats.falls++; }
  else if (reason === 'caught') play('caught');
  // 舟土豆丢本子时的固定台词：字幕必显，--audio 开启时由年长女教师音轨播放
  ['wrong', 'caught', 'fall'].forEach(function (n) { var a = AU[n]; if (a) { try { a.pause(); } catch (e) {} } });
  play('jiamo');
  subtitle('🥔 舟土豆：家默给我抄一遍，罩圆记下来', 4);
  S.busy = true; S.copyReason = reason; S.phase = 'copy'; S.sleepFast = null;
  S.sleepiness = 0; updateHUD();   // 被罚抄家默时困意清零
  syncLectureAudio();   // 抄家默期间暂停主音频（jiamo 台词语音照常播）
  if (S.zone !== 'classroom') { setZone('classroom'); S.player.x = 7.0; S.player.z = -7.5; }
  // 老师扔小黄本
  book.visible = true;
  throwBook = { t: 0, a: { x: -1.4, z: -8.9 }, b: { x: S.player.x, z: S.player.z }, done: function () {
    play('copygo'); subtitle('📒 小黄本到手！「家默给我抄一遍，罩圆记下来」——圆二船自己走向后面的柜子……', 4);
    autoWalk = { path: [{ x: -5.5, z: 8.4 }], done: openCopyUI };
  } };
}
function openCopyUI() {
  var words = homework(S.classNo);          // 每节课固定，不随机
  S.copyText = words.join(' ');
  S.typed = '';
  var t = document.querySelector('#copyPanel .booktitle');
  if (t) t.textContent = '家默内容 · 第 ' + S.classNo + ' 节课 · ' + unitOf(S.classNo) + '（10 个词组）';
  showPanel('copyPanel'); renderCopy();
  subtitle('✏️ 四线三格英语本：把左边的家默内容用键盘抄到右边；也可按 Z / 点「趴下睡觉」躲过这节课。', 5);
}
function renderCopy() {
  var src = $('copySrc'), dst = $('copyDst'); src.innerHTML = ''; dst.innerHTML = '';
  var target = S.copyText;
  for (var i = 0; i < target.length; i++) {
    var a = document.createElement('span'); a.textContent = target[i] === ' ' ? '·' : target[i]; src.appendChild(a);
  }
  for (var j = 0; j < S.typed.length; j++) {
    var b = document.createElement('span'); b.textContent = S.typed[j] === ' ' ? '·' : S.typed[j];
    b.className = (S.typed[j] === target[j]) ? 'ch-done' : 'ch-bad'; dst.appendChild(b);
  }
  var next = target[S.typed.length];
  if (next !== undefined) { var c = document.createElement('span'); c.textContent = next === ' ' ? '·' : next; c.className = 'ch-next'; dst.appendChild(c); }
  $('copyProgress').textContent = S.typed.length + ' / ' + target.length;
  var wrong = S.typed !== target.slice(0, S.typed.length);
  var done = (S.typed === target);
  $('copyHint').textContent = done ? '抄完啦，可以交给老师' : (wrong ? '有写错的字，按 Backspace 改回来' : '下一个字母：' + (next === ' ' ? '空格' : next));
  $('btnCopyDone').disabled = !done;
}
function copyKey(e) {
  if (S.phase !== 'copy' || !$('copyPanel').classList.contains('show')) return;
  if (e.key === 'Backspace') { S.typed = S.typed.slice(0, -1); e.preventDefault(); renderCopy(); return; }
  if (e.key.length === 1 && S.typed.length < S.copyText.length) { S.typed += e.key; e.preventDefault(); renderCopy(); }
}
function finishCopy() {
  if (S.phase !== 'copy' || S.typed !== S.copyText) return;
  showPanel(null); S.stats.copies++; happy(-1); if (S.phase === 'gameover') return; play('copyok');
  subtitle('📒 家默抄完了，回座位坐好。开心值 −1', 4); toast('抄家默完成 · 开心值 −1');
  autoWalk = { path: [{ x: -5.5, z: 5.0 }, { x: SEATS[MY_SEAT].x, z: SEATS[MY_SEAT].z }], done: function () {
    S.busy = false; S.phase = S.period === 'class' ? 'class' : 'break'; S.lookFront = true;
    S.pendingQuiz = false;
    syncLectureAudio();   // 抄完回到座位：按课堂进度续上主音频
    autoSave();
  } };
}
function doSleep(fromCopy, forced) {
  if (S.miniGame) closeMiniGame();   // 困到自动入睡 / 手动睡：先收起游戏机
  closePaperView();                    // 卷子浮层不挡渐黑画面
  var inCopy = (S.phase === 'copy' && S.busy), inExam = (S.period === 'exam');
  var inOffice = (S.zone === 'office'), inCab = (S.cabHidden || S.cabInside >= 0);
  if (S.zone === 'outside') { toast('这里不许睡觉！'); return; }
  if ((S.period !== 'class' && !inExam) || S.phase === 'gameover' || S.paused) { toast('现在不能睡觉'); return; }
  if (inOffice && S.period === 'break') { toast('现在不能睡觉'); return; }
  if (!inCopy && !forced && !(S.phase === 'class' && !S.busy) && !(inExam && S.phase === 'exam' && !S.busy)) { toast('现在不能睡觉'); return; }
  var left = Math.max(1, S.minutesLeft), r = Math.random(), result, seconds, minutes;
  if (inCopy) {
    // 抄家默时睡觉：不会被老师问到问题，被「着火啦」叫醒概率更高(85%)，且不会自然醒（除下课）
    result = (left <= 6 || r >= 0.85) ? 'bell' : 'fire';
    seconds = (result === 'bell') ? 15 : 8;
    minutes = (result === 'bell') ? left : Math.min(5, Math.max(1, left - 1));
  } else if (forced) {
    // 困意到 10 自动入睡：不会被老师点名、不会更开心；80% 被「着火啦」叫醒，否则睡到下课
    result = (left <= 6 || r >= 0.8) ? 'bell' : 'fire';
    seconds = (result === 'bell') ? 15 : 8;
    minutes = (result === 'bell') ? left : Math.min(5, Math.max(1, left - 1));
  } else {
    // 普通睡觉：被叫醒 60% / 被提问 25% / 一觉睡到下课 15%
    result = (left <= 6 || r >= 0.85) ? 'bell' : (r < 0.6 ? 'fire' : 'quiz');
    seconds = (result === 'bell') ? 15 : 8;
    minutes = (result === 'bell') ? left : Math.min(5, Math.max(1, left - 1));
  }
  // 距离下课 ≤5 分钟时睡觉：一律直接睡到下课铃，且只持续 8 秒（不是 15 秒）
  var nearBell = (left <= 5);
  if (nearBell) { result = 'bell'; seconds = 8; minutes = left; }
  // 柜子里 / 办公室里可以睡觉：一键睡到下课铃（8 秒快进剩余分钟），期间不会被发现
  var fastToBell = inOffice || inCab;
  if (fastToBell) { result = 'bell'; seconds = 8; minutes = left; }
  if (inExam) {
    // 考试睡觉：强制交卷、全程无声，只会一直睡到下课铃（不能提前醒），时间快进到收卷
    result = 'bell'; seconds = 8; minutes = left;
    if (S.examPaper) { S.examPaper.submitted = true; renderExamPaper(); }
    drawBoard(); drawPapers();
    toast('📝 强制交卷！趴下后一觉睡到考试结束，中途不能醒');
  }
  if (inCopy) {
    // 抄家默时趴下睡觉：仍算抄了一次（统计 +1、开心值 −1），只是不用再手动抄完
    autoWalk = null; throwBook = null; book.visible = false; S.typed = '';
    S.stats.copies++; happy(-1);
    if (S.phase === 'gameover') return;   // 开心值归零，保留失败面板
  }
  S.sleepFast = { acc: 0, seconds: seconds, minutes: minutes, step: seconds / minutes,
                  done: 0, result: result, fromCopy: inCopy, forced: !!forced };
  S.phase = 'sleep';
  muteAllAudio(); syncLectureAudio();   // 睡觉全程无声；快进期间换篇也不再播放
  S.sleepiness = 0;   // 只要进入睡觉状态，困意立刻清零
  showPanel(null); fadeToBlack(true, seconds);
  S.focus = false;   // 睡觉退出专注
  stamina(15 + Math.min(30, minutes));   // 睡觉恢复体力：下课/被叫醒都算睡过
  if (S.phase === 'gameover') return;
  S.stats.sleeps++;
  if (inExam) subtitle('📝💤 考试太困，强制交卷后趴下睡着了——一觉睡到下课铃，中途不会醒来，舟土豆收卷后公布分数。', 6);
  else subtitle(inCopy ? '💤 抄家默太困了，干脆趴下睡着（不会被老师点名，但很容易被同学叫醒；仍算抄了一次家默，开心值 −1）……'
           : forced ? '😴 困意到 10，撑不住睡着了……（不会更开心，也不会被老师点名）'
                    : '💤 圆二船趴下了，眼前渐渐变黑……困意立刻清零（点击画面 / 按任意键可提前醒来）', 4);
  toast(inExam ? '📝 强制交卷 · 一觉睡到考试结束（中途无声、不能提前醒）'
        : inCopy ? '📒 抄写时睡觉：仍算抄了一次家默（开心值 −1）；不会自然醒（除下课），85% 被「着火啦！」叫醒'
        : forced ? '😴 困到自动入睡（不增加开心值）' : '💤 睡着了 · 困意已清零（视角渐黑）');
  if (nearBell) {
    subtitle('⏰ 只剩 ' + left + ' 分钟就下课了，一觉直接睡到下课铃（8 秒）……', 4);
    toast('💤 快下课了 · 直接睡到下课（8 秒）');
  }
  if (fastToBell) {
    if (inOffice) { S.officeSleep = true; subtitle('💤 在老师办公室里趴下，一键睡到下课铃……', 4); toast('💤 办公室里一键睡到下课'); }
    else { subtitle('📦💤 躲在柜子里也能睡了，一觉直接睡到下课铃，等舟土豆离开再出去……', 4); toast('📦 柜内一键睡到下课'); }
  }
  updateHUD();
}
function wakeUp(manual) {
  if (S.phase !== 'sleep') return;
  // 考试睡觉只会一直睡到下课铃：按任意键 / 点画面都不能提前醒
  if (S.period === 'exam' && manual) { toast('📝 考试中睡觉只会一直睡到下课铃，不能提前醒'); return; }
  var sf = S.sleepFast; S.sleepFast = null;
  S.sleepiness = 0;   // 醒来清零困意
  showPanel(null); fadeToBlack(false);
  var result = sf ? sf.result : 'fire', fromCopy = sf && sf.fromCopy, forced = sf && sf.forced;
  if (result === 'bell') {
    if (S.period === 'class') { S.minutesLeft = 0; startBreak(); }
    else { S.phase = 'break'; }
    return;
  }
  autoWalk = null; throwBook = null; book.visible = false;
  S.typed = ''; S.pendingQuiz = false;
  S.phase = S.period === 'class' ? 'class' : 'break';
  syncLectureAudio();   // 醒来：按课堂进度算出该播哪篇、播到哪里
  if (fromCopy) {
    // 从后面的柜子自己走回最后一排；走完之前保持 busy，避免「上课离座被看到」再罚抄
    autoWalk = { path: [{ x: -5.5, z: 5.0 }, { x: SEATS[MY_SEAT].x, z: SEATS[MY_SEAT].z }], done: function () {
      S.busy = false; S.lookFront = true; syncLectureAudio(); autoSave();
    } };
  } else S.busy = false;
  if (manual) {
    // 「不会自然醒」：抄写睡觉手动醒来不用再抄一遍，但已算抄了一次家默
    toast(fromCopy ? '😳 提前醒了，不用再抄一遍（已算抄了一次家默）' : (forced ? '😳 自己醒了（困意清零）' : '自己醒了'));
    subtitle(fromCopy ? '😳 自己揉揉眼睛醒了，不用再抄一遍了（已算抄了一次家默）。'
             : forced ? '😳 揉揉眼睛醒了，但刚才是困到睡着的，并不更开心。'
                      : '😳 圆二船自己揉揉眼睛醒了。', 3);
    autoSave(); return;
  }
  if (result === 'fire') {
    play('fire'); subtitle('🔥 同学：着火啦！着火啦！快醒醒！', 4);
    toast(fromCopy ? '被「着火啦！」叫醒了（85%）· 不用再抄一遍，已算抄了一次家默' : '被「着火啦！」叫醒了（8 秒）');
    if (fromCopy) subtitle('🔥 同学：着火啦！快醒醒！——醒来不用再抄一遍，但刚才已算抄了一次家默。', 4);
  } else {
    play('wake'); subtitle('🥔 舟土豆点名了，快回答问题！', 4); toast('被老师问到问题（8 秒）');
    for (var i = 0; i < S.quizPlan.length; i++) {
      if (S.quizPlan[i] > 40 - S.minutesLeft) { S.quizPlan[i] += 12; break; }
    }
    triggerQuiz(); return;
  }
  autoSave();
}
function togglePause() {
  if (S.phase === 'menu' || S.phase === 'gameover') return;
  S.paused = !S.paused;
  if (S.paused) { try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {} toast('⏸ 已回到主页（角色 / 时间 / 动画冻结，选「开始 / 继续游戏」继续）'); }
  else toast('▶ 继续游戏');
  syncLectureAudio();   // 暂停收声，继续时按进度恢复
  updateHUD();
}
function toggleFocus() {
  if (S.period !== 'class' || S.paused || S.phase === 'gameover' || S.phase === 'menu') { toast('上课时才能进入专注状态'); return; }
  S.focus = !S.focus;
  S.knownProgress = null;   // 走神 / 重新专注，都要等老师讲到下一篇才重新获知篇号
  if (S.focus) { subtitle('🎯 进入专注状态：等舟土豆讲到下一篇才知道第几篇；每分钟 −1 体力，体力靠睡觉恢复。', 5); toast('🎯 专注中 · 等讲到下一篇'); }
  else { subtitle('😌 退出专注状态（走神了），课堂进度重新变成问号。', 3); toast('退出专注'); }
  updateHUD();
}
function doKnock() {
  if (S.period === 'exam' && S.phase === 'exam' && !S.paused) {
    // 考试撬椅子：只警告「不要做小动作」，语音（warn.mp3）+ 字幕，不罚抄也不判作弊
    play('warn'); subtitle('🥔 舟土豆：考试不要做小动作，认真答题！', 4);
    toast('⚠ 舟土豆警告：考试不要做小动作（仅警告）'); return;
  }
  if (S.phase !== 'class' || S.period !== 'class' || S.busy || S.paused) { toast('上课才能撬椅子（抄家默 / 暂停时不行）'); return; }
  if (S.knockCD > 0) { toast('先缓一会儿再撬'); return; }
  S.knockCD = 1; S.stats.knocks++; play('knock'); happy(1);
  subtitle('🪑 咯吱——撬椅子真解压，开心值 +1', 3); toast('开心值 +1');
  if (Math.random() < 0.1) {
    subtitle('💥 哎哟，摔倒了！抄家默，生命值 −10', 4); toast('10% 摔倒事件！');
    startCopy('fall');
  } else autoSave();
}
function doJump() {
  if (S.period === 'exam' && S.phase === 'exam' && !S.paused) {
    gameOver('📝 考试作弊：考试时跳起来乱动，被舟土豆当场判为作弊，游戏失败'); return;
  }
  if (S.paused || S.phase === 'menu' || S.phase === 'gameover' || busyLike() ||
      document.querySelector('.panel.show') || S.busy) return;
  if (S.cabHidden || S.cabInside >= 0) return;   // 柜内空间太小不能跳；上课跳跃罚抄由下面分支处理
  if (S.period === 'class' && S.phase === 'class') {
    teacherCatch('上课不许跳！圆二船，去抄家默。'); return;
  }
  if (S.jumpY <= 0 && S.jumpV <= 0) S.jumpV = 4.6;
}
function togglePaperView() {
  if (S.phase === 'menu' || S.phase === 'gameover' || S.paused || busyLike() ||
      document.querySelector('.panel.show')) return;
  if (S.period === 'exam' || (S.examPaper && S.examPaper.active)) {
    if (paperOpen()) closePaperView(); else showExamPaper();
    return;
  }
  var v = $('paperView'); if (!v) return;
  var on = v.classList.toggle('show');
  if (on) {
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}   // 卷子界面鼠标自由，不锁定
    var ch0 = $('crosshair'); if (ch0) ch0.style.display = 'none';
    var plan = (S.lessonPlan && S.lessonPlan.length === 8) ? S.lessonPlan : [1, 2, 3, 4, 5, 6, 7, 8];
    $('paperList').innerHTML = plan.map(function (n, i) {
      var r = readingOf(n);
      return '<li><b>' + (i + 1) + '.</b> ' + r.t + ' / ' + r.en + '<span>' + unitOfLesson(n) + '</span>' +
        '<em>' + r.p + '</em><small>' + r.q + '  A. ' + r.o[0] + '  B. ' + r.o[1] + '  C. ' + r.o[2] + '  D. ' + r.o[3] + '</small></li>';
    }).join('');
    $('paperSub').textContent = '第 ' + S.classNo + ' 节课 · 现在讲评第 ' + (S.progress || 1) + ' / 8 篇 · 按 V 收起';
    toast('📄 摊开桌上的白色卷子（滚轮看全文，按 V 或 Esc 收起）');
  } else closePaperView();
}
function skipBreak() {
  if (S.period !== 'break' || S.paused || S.phase === 'gameover' || S.busy || busyLike()) { toast('只能在下课时按 Q 跳过'); return; }
  if (document.querySelector('.panel.show')) return;
  S.sleepFast = null; S.breakLeft = 0;
  // 躲在柜子里按 Q 跳过下课：只推进时间到上课，绝不传送玩家。
  // startClass() 里的 hiddenAtClass 分支会保留柜内状态、不动 player / 相机 / zone，
  // 舟土豆照常闪现回讲台，玩家仍可继续躲柜、玩游戏机或从柜后暗门出去。
  var hiddenAtSkip = S.cabHidden && S.cabInside >= 0 && S.zone === 'classroom';
  if (hiddenAtSkip) {
    subtitle('⏭ 躲在小柜里按 Q 跳过下课——上课铃响了，但你没被传送，继续躲着。', 4);
    toast('📦 躲柜中跳过下课 · 不会被传送');
  } else {
    subtitle('⏭ 按 Q 跳过课间，提前上课！', 3); toast('⏭ 跳过下课');
  }
  startClass();
}
function doDoor() {
  if (S.paused) return;
  if (aimedOwnDesk()) return;   // 准星对着自己的课桌：按 E 完全没反应
  var nb = nearBar();
  if (nb >= 0) { startExercise(nb); return; }
  // 办公室粉笔盒：老师不在时拿粉笔（可堆叠、可无限拿）
  if (aimedChalkBox()) { takeChalk(); return; }
  var ao = aimedOutsideTarget();   // 墙角两个物件按最近命中互斥
  // 垃圾桶旁饮水机：给水杯灌水，5 秒灌满 1.5 升
  if (ao === 'dispenser') { fillCup(); return; }
  // 墙角垃圾桶：准星瞄准按 E 翻找，第一次翻出联想 64GB A1 红色 SD 卡
  if (ao === 'trash') { searchTrash(); return; }
  // 小卖部收银台 / 小卖部附近的下水道 / 同学的课桌
  if (ao === 'shop') { openShop(); return; }
  if (ao === 'sewer') { searchSewer(); return; }
  if (aimedDesk() >= 0) { searchDesk(aimedDesk()); return; }
  // 办公室办公桌上的游戏机：准星对着按 E 拿回（下课时舟土豆在里面，不敢拿）
  if (S.zone === 'office' && S.gamepadLost && aimedGamepad()) {
    if (S.period === 'break') {
      subtitle('🥔 舟土豆就在办公室里，圆二船不敢伸手去拿游戏机……', 4);
      toast('下课了 · 舟土豆在办公室里，无法拿取'); return;
    }
    S.gamepadLost = false; syncDeskPad(); renderBag();
    subtitle('🎮 趁舟土豆回教室上课，从办公桌上把游戏机拿回来了！', 5);
    toast('🎮 拿回游戏机 · 又能玩了'); autoSave(); return;
  }
  // 每个柜子背后那面墙都有一扇隐藏门：目视它按 E 像门一样打开，上课也能走、不会被发现
  var hdi = aimedHiddenDoorIdx();
  if (hdi >= 0) {
    S.hiddenDoors[hdi] = !S.hiddenDoors[hdi]; syncHiddenDoor();
    var isOpen = S.hiddenDoors[hdi];
    subtitle(isOpen ? '🚪 柜后那面墙悄悄转开了——柜子背后直通室外，上课也不会被发现，走出去吧！'
                    : '🚪 柜后那面墙转回去了，和原来一模一样。', 5);
    toast(isOpen ? '🚪 那面墙悄悄转开了（上课也可用，不会被发现）' : '🚪 那面墙转回去了，和原来一模一样');
    return;
  }
  // 办公室门（室外 / 办公室内按 E 开合）
  if (nearOfficeDoor()) {
    S.officeDoor = !S.officeDoor;
    subtitle(S.officeDoor ? '🚪 老师办公室的门开了。' : '🚪 老师办公室的门关上了。', 3);
    toast(S.officeDoor ? '办公室门已打开' : '办公室门已关上'); return;
  }
  // 柜子交互在上课 / 下课都允许（上课开柜或自己出来会被舟土豆丢家默本）
  var aim = aimedCabinet();
  if (S.cabHidden) {
    S.cabHidden = false; S.cabLock = false; S.cabGrace = 0; S.cabOpen = S.cabInside; syncCabinets();
    if (!teacherGone()) {
      var outInClass = (S.period === 'class');
      if (outInClass) teleportToSeat();   // 上课出柜：自动回座，不用留在柜边被反复抓
      subtitle('📦 柜门打开了，圆二船自己爬了出来……', 3);
      if (outInClass) toast('📦 上课出柜 · 自动传送回最后一排座位');
      teacherCatch('上课时间从柜子里爬出来？去抄家默！');
    } else {
      subtitle('📦 舟土豆已经离开教室，安全地从柜子里出来了。', 3); toast('📦 老师走了，安全出柜');
    }
    return;
  }
  if (S.cabInside >= 0) {
    S.cabOpen = -1; S.cabHidden = true; syncCabinets();
    subtitle('📦 关上柜门躲进去了！里面太挤，每分钟 −1 体力；按 Z 一键睡到下课，按 E 开门出来。', 4);
    toast('躲进柜子 · 每分钟 −1 体力 · 按 Z 睡到下课'); return;
  }
  if (aim >= 0) {
    if (S.cabOpen === aim) { S.cabOpen = -1; syncCabinets(); subtitle('📦 柜门关上了。', 3); toast('柜门关上'); }
    else { S.cabOpen = aim; syncCabinets(); subtitle('📦 柜门开了！走进去，再按 E 关门就能躲在里面（里面每分钟 −1 体力）。', 4); toast('柜子已打开，走进去再按 E 躲起来'); }
    if (S.period === 'class') teacherCatch('上课不许打开柜子！圆二船，去抄家默。');
    return;
  }
  if (S.period !== 'break') {
    // 上课时从正门 / 后门溜回教室：舟土豆一定看见，抄家默
    var nearBack = S.zone === 'outside' && (dist2(S.player.x, S.player.z, 7.4, -7.5) < 4.5 || dist2(S.player.x, S.player.z, 7.4, 7.5) < 4.5);
    if (nearBack) { teleportToSeat(); teacherCatch('上课时间从正门 / 后门溜回教室？去抄家默！'); return; }
    toast('上课期间门是锁着的'); return;
  }
  var near = dist2(S.player.x, S.player.z, 7.4, -7.5) < 4.5 || dist2(S.player.x, S.player.z, 7.4, 7.5) < 4.5;
  if (!near && !S.outside) { toast('走到前门 / 后门（教室右侧）再按 E'); return; }
  S.doorOpen = !S.doorOpen; syncDoor();
  subtitle(S.doorOpen ? '🚪 门打开了，出去走走吧！' : '🚪 门关上了。', 3);
}
/* ===== 粉笔盒 / 饮水机 / 水杯 ===== */
/* ===== 水枪：点击 / 按住鼠标左键喷水（每 100 毫秒消耗水杯 2 毫升） ===== */
function hasWaterGun() { return (S.bag || []).indexOf('water_gun') >= 0; }
function canSpray() {
  return hasWaterGun() && !S.paused && !titleUI() && !S.miniGame && !S.exercise &&
    !busyLike() && !document.querySelector('.panel.show') && !paperOpen() && !bagOpen() &&
    S.phase !== 'menu' && S.phase !== 'gameover';
}
// 准星射线命中土豆老师（同区域、可见、22 米内）；射程拉长后上课从最后一排也能滋到讲台
function sprayHitTeacher() {
  if (!teacher || !teacher.visible || !rayCaster) return null;
  if (S.zone === 'classroom') { /* 上课在讲台 / 下课正从前门走出 */ }
  else if (S.zone === 'office' && (S.teacherOffice || teacherWalk)) { /* 老师在办公室里 */ }
  else return null;
  rayCaster.setFromCamera(rayCenter, camera);
  var hits = rayCaster.intersectObjects([teacher], true);
  for (var i = 0; i < hits.length; i++) if (hits[i].distance <= SPRAY_RANGE) return hits[i];
  // 方向兜底：远距离时准星已经对准老师、但射线可能从模型边缘擦过，仍算射中（不隔墙，仍限同区域）
  var d = new T.Vector3(Math.sin(S.yaw) * Math.cos(S.pitch), Math.sin(S.pitch), -Math.cos(S.yaw) * Math.cos(S.pitch));
  var to = new T.Vector3(teacher.position.x - camera.position.x, 1.75 - camera.position.y, teacher.position.z - camera.position.z);
  var len = to.length(); if (len > SPRAY_RANGE || len < 0.5) return null;
  to.normalize(); var dot = clamp(d.dot(to), -1, 1);
  if (Math.acos(dot) < 0.10) return { distance: len, point: new T.Vector3(teacher.position.x, 1.75, teacher.position.z), object: teacher };
  return null;
}
function updateSprayFx(dt) {
  if (!sprayFx || !splashFx) return;
  if (sprayFxT > 0 && dt > 0) {
    sprayFxT = Math.max(0, sprayFxT - dt);
    var cp = Math.cos(S.pitch), dir = new T.Vector3(Math.sin(S.yaw) * cp, Math.sin(S.pitch), -Math.cos(S.yaw) * cp);
    var right = new T.Vector3(Math.cos(S.yaw), 0, Math.sin(S.yaw));
    sprayFx.position.copy(camera.position).addScaledVector(dir, 0.35 + sprayLen / 2)
      .addScaledVector(right, 0.22).add(new T.Vector3(0, -0.16, 0));
    sprayFx.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir);
    sprayFx.scale.set(1, sprayLen, 1);
    sprayFx.visible = true;
  } else sprayFx.visible = false;
  if (splashFxT > 0 && dt > 0) {
    splashFxT = Math.max(0, splashFxT - dt);
    splashFx.position.copy(splashPos);
    splashFx.scale.setScalar(1 + (0.25 - splashFxT) * 5);
    splashFx.material.opacity = 0.8 * Math.min(1, splashFxT / 0.25);
    splashFx.visible = true;
  } else splashFx.visible = false;
}
// 兜底：指定喷射的那瓶只要不在背包里（被喝掉 / 丢弃 / 存档异常），立即切回清水，
// 不允许「瓶没了但还在喷可乐」；有喷射状态却没有有效源时也一并清干净
function guardColaSrc() {
  if (!S.colaSrc && !S.colaMode && !S.cola) return;
  if (S.colaSrc && S.cola > 0 && S.bag.indexOf(S.colaSrc) >= 0) return;
  S.colaSrc = null; S.cola = 0; S.colaMode = false;
  sprayOn = false; sprayAcc = 0;
  syncSprayColor();
  if (bagOpen()) renderBag();
  toast('💧 喷射的可乐不在背包里了，水枪换回清水');
}
function sprayTick() {
  guardColaSrc();
  var cola = S.colaMode && S.cola >= SPRAY_ML;
  if (S.colaMode && !cola) {   // 可乐喷完自动换回清水
    S.colaMode = false; S.cola = 0; syncSprayColor();
    toast('🥤 可乐喷完了，水枪换回清水'); cola = false;
  }
  if (cola) {
    if (S.cola < SPRAY_ML) { sprayOn = false; return; }
    S.cola -= SPRAY_ML;
  } else {
    if (S.water < SPRAY_ML) {
      sprayOn = false; sprayAcc = 0;
      toast('🥛 水杯没水了，去垃圾桶旁的饮水机按 E 灌水（5 秒灌满 1.5 升）');
      return;
    }
    S.water -= SPRAY_ML;
  }
  spraySaveAcc += SPRAY_STEP;
  syncSprayColor();
  if (bagOpen()) renderBag();
  if (craftShowing()) renderCraft();
  sprayFxT = SPRAY_STEP; sprayLen = SPRAY_RANGE - 2;
  var hit = sprayHitTeacher();
  if (hit) {
    sprayLen = Math.max(0.5, hit.distance - 0.3);
    splashPos.copy(hit.point); splashFxT = 0.25;
    teacherWipe = 2;
    if (wipeCD <= 0) { wipeCD = 5; subtitle(cola ? SPRAY_COLA_LINE : SPRAY_LINE, 4); }
  }
  // 指定的那一瓶喷完才真正消耗掉，水枪自动换回清水（本次水柱仍保留可乐色）
  if (cola && S.colaMode && S.cola < SPRAY_ML) {
    var src = S.colaSrc, k = src ? S.bag.indexOf(src) : -1;
    if (k >= 0) S.bag.splice(k, 1);
    S.colaSrc = null; S.cola = 0; S.colaMode = false;
    toast('🥤 这瓶可乐喷完了，水枪换回清水'); renderBag(); autoSave();
  }
}

/* ===== 零钱 / 零食 / 可乐 / 小卖部 / 下水道 / 同学的课桌 ===== */
function addCoins(n) {
  for (var i = 0; i < n; i++) S.bag.push('coin');
  renderBag();
}
function addColaBottle() {
  var id = 'cola:' + (++S.colaSeq);
  S.bag.push(id); renderBag(); return id;
}
function colaBottleIndex() {
  for (var i = 0; i < S.bag.length; i++) if (isColaBottle(S.bag[i])) return i;
  return -1;
}
// 每瓶可乐自己的「🥤 喷射可乐」按钮：指定这一瓶作为喷射弹匣（瓶留在背包里，容量边喷边扣）
// 再点一次就是「💧 改回喷水」；在别的瓶上点喷射时，之前那瓶会自动关闭喷射状态
function sprayCola(id) {
  if (!hasWaterGun()) { toast('💦 先做出水枪，才能喷射可乐'); return; }
  if (!isColaBottle(id) || S.bag.indexOf(id) < 0) return;
  if (S.colaSrc === id) {
    S.colaSrc = null; S.cola = 0; S.colaMode = false; syncSprayColor(); renderBag(); autoSave();
    toast('💧 改回喷水：水枪换回清水'); subtitle('💧 水枪换回清水，那瓶可乐留在背包里。', 3); return;
  }
  if (S.colaSrc) {   // 之前那瓶关闭喷射可乐（按钮文字复位为「🥤 喷射可乐」）
    var old = S.colaSrc;
    S.colaSrc = null; S.cola = 0; S.colaMode = false;
    toast('🥤 换了一瓶：之前那瓶已关闭喷射可乐');
  }
  S.colaSrc = id; S.cola = COLA_CAP; S.colaMode = true; syncSprayColor(); renderBag(); autoSave();
  toast('🥤 指定这瓶 ' + COLA_CAP + ' 毫升可乐喷射，点击 / 按住鼠标左键喷可乐');
  subtitle('🥤 指定一瓶可乐装进水枪：喷出来是可乐色，滋到舟土豆她会问怎么黏黏的；这瓶喷完才会消失。', 5);
}
// 兼容入口：没有指定瓶时，取当前喷射源或第一瓶
function toggleColaSpray() {
  if (!hasWaterGun()) { toast('💦 先做出水枪，才能喷射可乐'); return; }
  if (S.colaSrc) { sprayCola(S.colaSrc); return; }
  var idx = colaBottleIndex();
  if (idx < 0) { toast('🥤 背包里没有可乐，去小卖部买一瓶'); return; }
  sprayCola(S.bag[idx]);
}
function eatSnack() {
  if (stackCount('snack') < 1) return;
  consumeItem('snack', 1);
  happy(8); stamina(10);   // 零食：开心 +8、体力 +10
  renderBag(); autoSave();
  toast('🍪 吃了一块曲奇饼干，开心值 +8 / 体力 +10'); subtitle('🍪 趁舟土豆转身，圆二船偷偷吃了一块曲奇饼干。', 3);
}
function eatEnergyBar() {
  if (stackCount('energy_bar') < 1) return;
  consumeItem('energy_bar', 1);
  happy(3); stamina(20);   // 能量棒：开心 +3、体力 +20
  renderBag(); autoSave();
  toast('🍫 吃了一根能量棒，开心值 +3 / 体力 +20'); subtitle('🍫 一根能量棒下肚，圆二船精神多了。', 3);
}
function eatLollipop() {
  if (stackCount('lollipop') < 1) return;
  consumeItem('lollipop', 1);
  happy(12); stamina(4);   // 棒棒糖：和曲奇同价，开心更多、体力更少
  renderBag(); autoSave();
  toast('🍭 舔了一根棒棒糖，开心值 +12 / 体力 +4'); subtitle('🍭 棒棒糖真甜，圆二船心情大好。', 3);
}
function drinkCola(id) {
  var i = S.bag.indexOf(id); if (i < 0) return;
  var wasSpray = (S.colaSrc === id);
  S.bag.splice(i, 1);
  if (wasSpray) {   // 喷到一半把那瓶喝掉：立即换回喷水，不再消耗虚拟可乐
    S.colaSrc = null; S.cola = 0; S.colaMode = false;
    sprayOn = false; sprayAcc = 0; syncSprayColor();
  }
  S.happy = clamp(S.happy + 5, 1, 100);
  renderBag(); autoSave();
  toast('🥤 喝掉一瓶 ' + COLA_CAP + ' 毫升可乐，开心值 +5'); subtitle('🥤 咕嘟咕嘟……一瓶可乐下肚。', 3);
  if (wasSpray) toast(colaBottleIndex() >= 0
    ? '💧 正在喷射的那瓶被喝掉，水枪换回清水；背包里还有可乐，可在对应格子上点「🥤 喷射可乐」重新指定'
    : '💧 正在喷射的那瓶被喝掉，背包里没有可乐了，水枪换回清水');
}
function searchSewer() {
  if (Math.random() < 0.3) {
    var n = 1 + Math.floor(Math.random() * 3);
    addCoins(n);
    subtitle('🕳 伸手在下水道里摸了摸，居然捞到 ' + n + ' 枚零钱！去小卖部买点东西吧。', 4);
    toast('🪙 捡到零钱 ×' + n);
  } else {
    addStackItem('wrapper');
    subtitle('🕳 下水道里只捞到一个零食包装袋，没有任何用处，可以丢掉。', 4);
    toast('捞到 零食包装袋（没有任何用处）');
  }
  autoSave();
}
// 对着同学的课桌按 E：一定会摸到零钱（数量绝对 > 0）
function searchDesk(idx) {
  if (S.period !== 'break') return;   // 上课 / 考试期间不能翻同学课桌（连冷却提示也不弹）
  if ((S.deskSearched || []).indexOf(idx) >= 0) {   // 冷却到下一个下课才恢复
    subtitle('🪙 什么也没找到……这张课桌已经被翻过了，等下个下课再来。', 4);
    toast('🪙 什么也没找到'); return;
  }
  (S.deskSearched = S.deskSearched || []).push(idx);
  var n = 1 + Math.floor(Math.random() * 3);
  addCoins(n); autoSave();
  subtitle('🪙 在第 ' + (idx + 1) + ' 张课桌里摸到 ' + n + ' 枚零钱，反正不会是空的。', 4);
  toast('🪙 找到零钱 ×' + n);
}
function shopOpen() { var p = $('shopPanel'); return !!(p && p.classList.contains('show')); }
function openShop() {
  renderShop(); $('shopPanel').classList.add('show');
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  var ch = $('crosshair'); if (ch) ch.style.display = 'none';
}
function closeShop() {
  var p = $('shopPanel'); if (p) p.classList.remove('show');
  var ch = $('crosshair'); if (ch && !document.querySelector('.panel.show') && !bagOpen()) ch.style.display = 'block';
}
var SHOP_GOODS = [
  { id: 'snack',      icon: '🍪', name: '曲奇饼干', price: 2, desc: '背包里可食用（开心 +8 / 体力 +10），可丢弃、可堆叠' },
  { id: 'lollipop',   icon: '🍭', name: '棒棒糖',   price: 2, desc: '和曲奇同价，食用开心 +12（更多）/ 体力 +4（更少），可丢弃、可堆叠' },
  { id: 'cola',       icon: '🥤', name: '可乐',     price: 5, desc: COLA_CAP + ' 毫升塑料瓶装，可饮用、可丢弃、无法堆叠' },
  { id: 'energy_bar', icon: '🍫', name: '能量棒',   price: 8, desc: '背包里可食用（开心 +3 / 体力 +20），可丢弃、可堆叠' }
];
function renderShop() {
  var m = $('shopMoney'), l = $('shopList'); if (!l) return;
  var money = coinCount();
  if (m) m.textContent = '🪙 手里的零钱：' + money + ' 枚　·　准星对着收银台按 E 打开，按 Esc / 「离开小卖部」关闭';
  l.innerHTML = SHOP_GOODS.map(function (g) {
    var can = money >= g.price;
    return '<div class="shop-row"><span class="shop-ic">' + g.icon + '</span>' +
      '<span class="shop-info"><b>' + escHtml(g.name) + '　' + g.price + ' 枚零钱</b><small>' + escHtml(g.desc) + '</small></span>' +
      '<button data-buy="' + g.id + '"' + (can ? '' : ' disabled') + '>购买</button></div>';
  }).join('');
}
function buyShop(kind) {
  var g = null;
  for (var i = 0; i < SHOP_GOODS.length; i++) if (SHOP_GOODS[i].id === kind) g = SHOP_GOODS[i];
  if (!g) return;
  if (coinCount() < g.price) { toast('🪙 零钱不够'); return; }
  consumeItem('coin', g.price);
  if (kind === 'cola') addColaBottle(); else addStackItem(kind);
  renderShop(); renderBag(); autoSave();
  toast('🛒 买到 ' + g.name + '（−' + g.price + ' 枚零钱）');
  subtitle('🛒 在小卖部买了' + g.name + '，零钱少了 ' + g.price + ' 枚。', 3);
}

var WATER_CAP = 1500;   // 水杯 1.5 升
function takeChalk() {
  if (teacherInOffice()) {
    subtitle('🥔 舟土豆就在办公室里，圆二船不敢拿粉笔盒里的粉笔……', 4);
    toast('下课时舟土豆在办公室里，无法拿粉笔'); return;
  }
  addStackItem('chalk');
  var n = stackCount('chalk');
  subtitle('🖍 趁舟土豆不在，从办公桌粉笔盒里拿了一根粉笔（共 ' + n + ' 根，可堆叠）。', 4);
  toast('🖍 获得 粉笔' + (n > 1 ? ' ×' + n : '')); autoSave();
}
function fillCup() {
  if (S.waterFill) { toast('🚰 正在灌水……5 秒后灌满'); return; }
  if (S.water >= WATER_CAP) { toast('🥛 水杯已经满了（' + WATER_CAP + ' 毫升）'); return; }
  S.waterFill = { t: 0 };
  subtitle('🚰 把水杯放到饮水机下，水流哗哗地灌进杯子里……5 秒后灌满 1.5 升。', 5);
  toast('🚰 开始灌水 · 5 秒后灌满');
}
// 控制条里 E 的功能介绍随场景变化（优先级与 doDoor 一致）
function eActionText() {
  if (S.phase === 'menu') return '开门 / 开柜 / 锻炼';
  if (S.phase === 'gameover') return '游戏结束';
  if (S.paused) return '已冻结（按 Esc 继续）';
  if (S.phase === 'sleep' || S.sleepFast) return '睡着中（不可交互）';
  if (document.querySelector('.panel.show')) return '先处理当前界面';
  if (S.busy || S.exercise || busyLike()) return '当前不可用';
  if (S.period === 'exam') return '考试中（无交互）';
  var nb = nearBar();
  if (nb >= 0) return bars[nb].name + '锻炼（开心 +5 / 体力 −1）';
  if (aimedChalkBox()) return teacherInOffice() ? '舟土豆在办公室里，暂时不敢拿粉笔' : '从粉笔盒拿一根粉笔（可堆叠）';
  var ao = aimedOutsideTarget();
  if (ao === 'dispenser') return S.waterFill ? '正在灌水（5 秒后灌满）' : '用饮水机给水杯灌水（5 秒灌满）';
  if (ao === 'trash') return trashHint(false);
  if (ao === 'shop') return '在小卖部收银台买曲奇饼干 / 棒棒糖 / 可乐 / 能量棒';
  if (ao === 'sewer') return '翻找下水道（也许有零钱）';
  if (aimedOwnDesk()) return '';   // 自己的课桌：一个提示也没有
  var dsk = aimedDesk();
  if (dsk >= 0) return '翻翻同学的课桌找零钱';
  if (S.zone === 'office' && S.gamepadLost && aimedGamepad())
    return S.period === 'break' ? '舟土豆在办公室内，暂时不敢拿游戏机' : '拿回办公桌上的游戏机';
  if (aimedHiddenDoor()) return hiddenDoorHint();
  if (nearOfficeDoor()) return (S.officeDoor ? '关上' : '打开') + '老师办公室的门';
  if (S.cabHidden) return S.period === 'class' ? '开门出来（上课出柜会被罚抄并回座）' : '开门出来（老师走了，安全）';
  if (S.cabInside >= 0 && S.cabOpen === S.cabInside) return '关上柜门躲在里面（每分钟 −1 体力）';
  var aim = aimedCabinet();
  if (aim >= 0) return (S.cabOpen === aim ? '关上柜门' : '打开柜子（进去再按 E 躲起来）') +
    (S.period === 'class' ? ' ⚠ 上课开柜会被罚抄' : '');
  if (S.period !== 'break') return '上课期间门是锁着的';
  var near = dist2(S.player.x, S.player.z, 7.4, -7.5) < 4.5 || dist2(S.player.x, S.player.z, 7.4, 7.5) < 4.5;
  if (!near && !S.outside) return '走到前门 / 后门（教室右侧）再按';
  return S.doorOpen ? '关上前后门' : '打开前后门';
}
function nearBar() {
  if (!S.outside || S.paused || S.exercise || busyLike() || S.busy) return -1;
  for (var i = 0; i < bars.length; i++) if (dist2(S.player.x, S.player.z, bars[i].x, bars[i].z) < 3.4) return i;
  return -1;
}
function startExercise(bi) {
  var b = bars[bi]; if (!b || S.exercise) return;
  S.exercise = { bi: bi, t: 0, dur: 3.4 };
  if (playerMesh) playerMesh.visible = true;   // 第一人称下临时显示自己，观看锻炼动画
  // 两条手臂：单杠时上举抓横杠，双杠时向下撑在两杠上
  exArms.forEach(function (a) { playerMesh.remove(a); }); exArms = [];
  if (playerMesh) [-1, 1].forEach(function (sd) {
    var arm = new T.Mesh(new T.CylinderGeometry(0.09, 0.09, 1, 8), mat(0xf0c9a0));
    arm.position.set(sd * 0.52, b.kind === 'high' ? 1.56 : 0.84, 0);
    arm.userData.side = sd; playerMesh.add(arm); exArms.push(arm);
  });
  subtitle(b.kind === 'high' ? '🏋 单杠：抓住横杠，一下一下把身体拉上去（引体向上）……'
                             : '🏋 双杠：双臂撑起身体，屈臂、伸臂、再撑起……', 4);
  toast('🏋 ' + b.name + '锻炼中');
}
function finishExercise() {
  var e = S.exercise; if (!e) return;
  S.exercise = null;
  exArms.forEach(function (a) { if (playerMesh) playerMesh.remove(a); }); exArms = [];
  if (playerMesh) playerMesh.visible = false;
  happy(5); stamina(-1);
  if (S.phase === 'gameover') return;
  var b = bars[e.bi];
  subtitle('✅ ' + b.name + '锻炼完成：开心值 +5，体力 −1', 4); toast('开心值 +5 · 体力 −1');
  autoSave();
}
function updateExercise(t) {
  var e = S.exercise; if (!e || !playerMesh) return;
  var b = bars[e.bi], k = Math.min(1, e.t / e.dur);
  var cycles = Math.max(0.001, k) * 3 * Math.PI * 2;
  var up = (Math.sin(cycles - Math.PI / 2) + 1) / 2;   // 0→1 周期起伏
  if (b.kind === 'high') {
    // 引体向上：身体在单杠下反复被拉起，手臂始终上举抓杠
    playerMesh.position.set(b.x, 0.18 + up * 0.72, b.z);
    playerMesh.rotation.set(0, 0, 0); playerMesh.scale.set(1, 0.94 + up * 0.06, 1);
  } else {
    // 双杠双臂撑起：身体在两杠之间上下，撑起时略前倾
    playerMesh.position.set(b.x, 0.62 + up * 0.42, b.z);
    playerMesh.rotation.set(0.12 - up * 0.12, 0, 0); playerMesh.scale.set(1, 0.95 + up * 0.05, 1);
  }
  // 手臂随身体升降伸缩：拉起 / 撑起时变短，落下时伸直
  exArms.forEach(function (arm) {
    if (b.kind === 'high') {
      // 肩部（局部 1.15）向上抓横杠：身体拉起时手臂变短
      var lh = 0.82 - up * 0.34;
      arm.scale.set(1, lh, 1); arm.position.y = 1.15 + lh / 2;
      arm.rotation.z = arm.userData.side * (0.08 + up * 0.12);
    } else {
      // 双臂向下撑在双杠上：撑起时手臂伸直、落下时屈臂
      var lp = 0.62 - up * 0.18;
      arm.scale.set(1, lp, 1); arm.position.y = 1.15 - lp / 2;
      arm.rotation.z = arm.userData.side * (0.05 + up * 0.22);
    }
  });
  // 第三人称观赏镜头：站在杠前 3.2 米看向杠中央
  camera.position.set(b.x, 1.55, b.z + 3.2);
  camera.lookAt(b.x, 1.45, b.z);
}
/* ============================ 游戏机（神秘土豆小游戏） ============================ */
function openMiniGame() {
  if (bagOpen()) closeBag();
  if (S.miniGame || S.paused || S.phase === 'menu' || S.phase === 'gameover' || busyLike() ||
      S.busy || S.exercise || document.querySelector('.panel.show') ||
      ($('paperView') && $('paperView').classList.contains('show'))) {
    if (S.phase !== 'menu' && S.phase !== 'gameover') toast('现在不方便掏游戏机'); return;
  }
  if (S.period === 'exam') {
    subtitle('🥔 舟土豆：考试还敢玩游戏机？作弊，零分处理！', 6);
    toast('📝 考试作弊 · 游戏失败');
    gameOver('📝 考试作弊：考试时掏游戏机被舟土豆当场抓住，判作弊，游戏失败');
    return;
  }
  if (S.gamepadLost) {
    toast('🎮 游戏机已经被舟土豆没收了，不能再玩了');
    subtitle('🥔 舟土豆：游戏机在我这儿，别想了。', 3); return;
  }
  var inCab = (S.cabHidden || S.cabInside >= 0);
  var hidden = inCab || S.zone === 'office' || S.zone === 'outside';   // 柜内 / 办公室 / 平地都看不见
  // 上课且不在隐蔽处 → 被舟土豆发现，游戏机没收（出现在办公室办公桌上）
  if (S.period === 'class' && !hidden) {
    S.gamepadLost = true; renderBag();
    subtitle('🥔 舟土豆：上课还敢玩游戏机？没收了，以后不能再玩！', 5);
    toast('🎮 游戏机被没收，不能再玩了');
    autoSave(); return;
  }
  S.miniGame = true; keys = {};
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  $('miniLayer').classList.add('show');
  showSwitchHome();   // 启动默认进入 HOME 主页（两款游戏可选），而不是直接进小游戏
  subtitle(inCab ? '🎮 躲在柜子里偷偷玩游戏机，舟土豆看不见，柜里也不掉体力。已进入 HOME 主页，按 Esc 收起。'
                 : (S.period === 'class' ? '🎮 在教室外面偷偷玩游戏机，舟土豆看不见。已进入 HOME 主页，按 Esc 收起。'
                                         : '🎮 下课了，安心玩一会儿游戏机。已进入 HOME 主页，按 Esc 收起。'), 5);
}
function closeMiniGame() {
  if (!S.miniGame) return;
  closeSDView();
  S.miniGame = false; miniApp = '';
  $('miniLayer').classList.remove('show');
  $('miniFrame').src = 'about:blank';   // 卸载小游戏，音效与循环一并停掉
  var sh = $('switchHome'); if (sh) sh.classList.add('show');   // 下次掏出游戏机仍默认主页
  homeSel = 0; renderHome(); syncSdEnter();
  clearMiniFx(); releaseMiniButtons(); keys = {};
  // 焦点还给主页面：否则 iframe 虽已卸载，键盘事件仍投到 about:blank，主游戏按键全部失灵
  try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}
  try { window.focus(); } catch (e) {}
  toast('🎮 收起游戏机');
}
/* ===== HOME 主页：两款游戏，启动游戏机默认显示；机身 ⌂ HOME 键随时返回 ===== */
var miniApp = '', homeSel = 0;
var MINI_GAMES = [
  { id: 'potato', file: '神秘土豆小游戏0.2.9.html', name: '神秘土豆小游戏 0.2.9' },
  { id: 'gta67',  file: 'GTA67.html',                 name: 'GTA 67 · 校园风云 逃学2.5D' }
];
function homeShowing() { var h = $('switchHome'); return !!(h && h.classList.contains('show')); }
function renderHome() {
  document.querySelectorAll('#switchHome .home-card').forEach(function (c, i) {
    c.classList.toggle('sel', i === homeSel);
  });
  var d = new Date(), hc = $('homeClock');
  if (hc) hc.textContent = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  var ht = $('miniHintText');
  if (ht) ht.textContent = '🏠 主页 · ◀▶ 选择 · A / Space 启动 · ⌂ HOME · Esc 收起';
}
function showSwitchHome() {
  miniApp = ''; homeSel = 0;
  closeSDView();   // 从 SD 卡 / 编辑 / HTML 运行界面按 ⌂ HOME 一律回主菜单
  var fr = $('miniFrame'); if (fr) fr.src = 'about:blank';
  var sh = $('switchHome'); if (sh) sh.classList.add('show');
  clearMiniFx(); releaseMiniButtons(); renderHome(); syncSdEnter();
  // 主页是父窗口 DOM，键盘焦点必须回到父窗口才能用方向键 / A / Space 选游戏
  try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}
  try { window.focus(); } catch (e) {}
}
function goSwitchHome() {
  if (!S.miniGame) return;
  showSwitchHome();
  toast('🏠 回到 HOME 主页');
}
function launchGame(i) {
  if (!S.miniGame || !homeShowing()) return;
  i = (i === 1) ? 1 : 0;
  miniApp = MINI_GAMES[i].id;
  closeSDView();
  var sh = $('switchHome'); if (sh) sh.classList.remove('show');
  clearMiniFx(); releaseMiniButtons();
  var fr = $('miniFrame'); if (fr) fr.src = MINI_GAMES[i].file;
  var ht = $('miniHintText');
  if (ht) ht.textContent = (i ? '🏫 GTA 67 · ' : '🥔 神秘土豆小游戏 · ') +
    '键盘或点击机身按键操作 · ⌂ HOME 回主页 · Esc 收起';
  toast('🎮 启动 ' + MINI_GAMES[i].name);
  setTimeout(function () { try { if (fr) fr.contentWindow.focus(); } catch (e) {} }, 180);
}
// 主页导航：机身方向键 / 键盘左右 = 选择，A / Space / Enter = 启动
function homeKey(code) {
  if (!S.miniGame || !homeShowing()) return;
  var c = code || '';
  if (c === 'KeyA' || c === 'ArrowLeft') { homeSel = 0; renderHome(); }
  else if (c === 'KeyD' || c === 'ArrowRight') { homeSel = 1; renderHome(); }
  else if (c === 'KeyJ' || c === 'Space' || c === 'Enter' || c === 'KeyE') launchGame(homeSel);
}
// 小游戏把键盘状态回传，父窗口据此让 Switch 两侧 Joy-Con 的按钮「按下去」
function miniKeyFx(code, down, onlyEl) {
  // onlyEl：鼠标点击时只点亮被点的那个实体；键盘回传未指定时只点亮第一个映射按钮，
  // 避免同一 code 映射到多个机身按键时整排按钮一起亮
  var el = onlyEl;
  if (!el) {
    var els = document.querySelectorAll('#switchBody [data-k]');
    for (var i = 0; i < els.length; i++) if (els[i].getAttribute('data-k') === code) { el = els[i]; break; }
  }
  if (!el) return;
  el.classList.toggle('down', down);
  var st = $('jcStick'), stR = $('jcStickR');
  if (st && stR) {
    var tilt = { KeyA: 'tilt-l', KeyD: 'tilt-r', KeyW: 'tilt-u', KeyS: 'tilt-d' }[code] || '';
    if (tilt) { if (down) { st.classList.remove('tilt-l', 'tilt-r', 'tilt-u', 'tilt-d'); st.classList.add(tilt); }
                else st.classList.remove(tilt); }
    // 右摇杆只在自身被点击时亮（由 onlyEl 处理），不随动作键一起亮
  }
  var jl = document.querySelector('.joy-left'), jr = document.querySelector('.joy-right');
  if (jl) jl.classList.toggle('lit', document.querySelectorAll('.joy-left .down').length > 0);
  if (jr) jr.classList.toggle('lit', document.querySelectorAll('.joy-right .down').length > 0);
}
function clearMiniFx() {
  document.querySelectorAll('#switchBody .down, #switchBody .tilt-l, #switchBody .tilt-r, #switchBody .tilt-u, #switchBody .tilt-d, #switchBody .lit')
    .forEach(function (el) { el.classList.remove('down', 'tilt-l', 'tilt-r', 'tilt-u', 'tilt-d', 'lit'); });
}
// 点击 Switch 机身按键 → 向 iframe 合成同 code 的键盘事件，等价于小游戏里的键盘操作；
// 同时立即点亮父窗口按键（iframe 回传的 mini-key 也会再点一次，幂等）。
// Phaser 3 的 KeyboardManager 按 event.keyCode 索引按键，所以合成事件必须补 keyCode / which。
var miniHeld = {}, miniClickEl = {};
var MINI_KEYCODE = { Space: 32, KeyA: 65, KeyD: 68, KeyW: 87, KeyS: 83, KeyJ: 74, KeyU: 85,
  KeyI: 73, KeyO: 79, KeyE: 69, KeyQ: 81, KeyN: 78, KeyM: 77, KeyX: 88, KeyH: 72,
  ShiftLeft: 16, Tab: 9, Enter: 13, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Escape: 27, Home: 36, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52, Digit5: 53 };
function miniSynth(code, down, el) {
  // 运行 SD 卡 html 时，机身按键要送到 sdFrame；否则送到主页游戏的 miniFrame
  var fr = null;
  if (sdRunning()) fr = $('sdFrame');
  else if (!homeShowing() && !sdShowing()) fr = $('miniFrame');
  if (fr && fr.contentWindow) {
    try {
      var K = fr.contentWindow.KeyboardEvent;
      var key = code === 'Space' ? ' ' :
        (code.indexOf('Key') === 0 ? code.slice(3).toLowerCase() :
         ({ ShiftLeft: 'Shift', Tab: 'Tab', Enter: 'Enter', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
            ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Escape: 'Escape', Home: 'Home' }[code] || code));
      var ev = new K(down ? 'keydown' : 'keyup',
        { code: code, key: key, bubbles: true, cancelable: true });
      var kc = MINI_KEYCODE[code] || 0;
      try {
        Object.defineProperty(ev, 'keyCode', { get: function () { return kc; } });
        Object.defineProperty(ev, 'which', { get: function () { return kc; } });
      } catch (e) {}
      fr.contentWindow.dispatchEvent(ev);
      // 点击父窗口机身按键会让 iframe 失焦，马上把焦点还回屏幕里的游戏，
      // 保证 Phaser 主循环持续运行（不会因 blur 卡顿），键盘状态照常回传点亮按键
      if (down) { try { fr.contentWindow.focus(); } catch (e2) {} }
    } catch (e) {}
  }
  miniKeyFx(code, down, el);
}
function releaseMiniButtons() {
  Object.keys(miniHeld).forEach(function (code) {
    if (miniHeld[code]) { miniSynth(code, false, miniClickEl[code]); miniHeld[code] = false; delete miniClickEl[code]; }
  });
}
function bindSwitchButtons() {
  document.querySelectorAll('#switchBody [data-k]').forEach(function (el) {
    var code = el.getAttribute('data-k');
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      if (!S.miniGame) return;
      miniHeld[code] = true; miniClickEl[code] = el;
      // 主页：机身按键用于选游戏 / 启动，不向 about:blank 合成键盘事件
      if (homeShowing()) { miniKeyFx(code, true, el); homeKey(code); }
      else miniSynth(code, true, el);
    });
    var up = function (e) {
      if (!miniHeld[code]) return;
      e && e.preventDefault();
      miniHeld[code] = false;
      var ce = miniClickEl[code] || el;
      if (homeShowing()) miniKeyFx(code, false, ce);
      else miniSynth(code, false, ce);
      delete miniClickEl[code];
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointerleave', up);
    el.addEventListener('pointercancel', up);
  });
  // 机身 ⌂ HOME 键（右 Joy-Con 圆形房子键，真实 Switch 布局）：按下进入主页
  var hb = document.querySelector('.sbtn.homebtn');
  if (hb) hb.addEventListener('pointerdown', function (e) {
    e.preventDefault(); if (!S.miniGame) return;
    hb.classList.add('down'); setTimeout(function () { hb.classList.remove('down'); }, 150);
    goSwitchHome();
  });
  // 主页两张游戏卡片：点击直接启动
  document.querySelectorAll('#switchHome .home-card').forEach(function (c) {
    c.addEventListener('click', function () { if (S.miniGame) launchGame(+c.getAttribute('data-game')); });
  });
  // 鼠标在按钮外松开也要复位，避免按键卡住
  addEventListener('pointerup', function () { if (S.miniGame) releaseMiniButtons(); });
  addEventListener('pointercancel', function () { if (S.miniGame) releaseMiniButtons(); });
}
bindSwitchButtons();
/* ===== GTA67 云存档桥 =====
   仅当「舟土豆的英语课」处于云存档模式且已配置存档名（S.cloud && S.slot）时启用；
   否则一律回 disabled，GTA67 不写任何 localStorage、不落任何文件。
   存档内容转发到官方启动器的 /api/gta/load 与 /api/gta/save，
   落在 cloud_saves/<IP>/<存档名>.gta67，与主游戏 <存档名>.json 并排、按槽独立。 */
function gta67Bridge(e) {
  var fr = $('miniFrame');
  if (!fr || !fr.contentWindow || e.source !== fr.contentWindow) return false;
  var d = e.data;
  if (!d || typeof d !== 'object' || !d.type) return false;
  var send = function (o) { try { fr.contentWindow.postMessage(o, '*'); } catch (x) {} };
  if (d.type === 'gta67-ready') {
    var en = !!(S.cloud && S.slot);
    send({ type: 'gta67-config', enabled: en, slot: en ? S.slot : '' });
    if (!en) { send({ type: 'gta67-loaded', data: null }); return true; }
    fetch('api/gta/load?slot=' + encodeURIComponent(S.slot), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { send({ type: 'gta67-loaded', data: (j && j.ok && j.data) || null }); })
      .catch(function () { send({ type: 'gta67-loaded', data: null }); });
    return true;
  }
  if (d.type === 'gta67-save') {
    var en2 = !!(S.cloud && S.slot);
    if (!en2) { send({ type: 'gta67-saved', ok: false, disabled: true }); return true; }
    var slot = S.slot;
    fetch('api/gta/save', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: slot, data: d.data }) })
      .then(function (r) { return r.json(); })
      .then(function (j) { send({ type: 'gta67-saved', ok: !!(j && j.ok), slot: slot }); })
      .catch(function () { send({ type: 'gta67-saved', ok: false, slot: slot }); });
    return true;
  }
  return false;
}
addEventListener('message', function (e) {
  if (gta67Bridge(e)) return;
  if (e.data === 'minigame-esc') { closeMiniGame(); return; }
  if (e.data === 'mini-home') { goSwitchHome(); return; }   // GTA 67 内按 Home 也可回主页
  if (e.data && e.data.type === 'mini-key') {
    if (e.data.all === false) { clearMiniFx(); return; }
    miniKeyFx(e.data.code, !!e.data.down, miniClickEl[e.data.code]);
  }
});
function gameOver(reason) {
  if (S.miniGame) closeMiniGame();   // 失败结算前收起游戏机
  if (paperOpen()) closePaperView();
  if (S.phase === 'gameover') return;
  S.phase = 'gameover'; showPanel(null);
  $('overTitle').textContent = '游戏失败';
  $('overDesc').textContent = reason + '  共上了 ' + S.classNo + ' 节课，答对 ' + S.stats.correct + ' 次，抄家默 ' + S.stats.copies + ' 次。';
  showPanel('overPanel');
  syncLectureAudio();
}

/* ============================ 输入与主循环 ============================ */
var keys = {};
function movePlayer(dt) {
  if (S.period === 'exam' && S.phase === 'exam' && !S.paused) {
    var f = (keys.w || keys.ArrowUp ? 1 : 0) - (keys.s || keys.ArrowDown ? 1 : 0),
        r = (keys.d || keys.ArrowRight ? 1 : 0) - (keys.a || keys.ArrowLeft ? 1 : 0);
    if (f || r) { gameOver('📝 考试作弊：考试时离开座位乱动，被舟土豆当场判为作弊，游戏失败'); return; }
  }
  if (autoWalk || S.busy || busyLike() || S.phase === 'menu' || S.phase === 'gameover' || S.cabLock || S.exercise || S.miniGame) return;
  if (S.cabInside >= 0 && S.cabGrace > 0) { S.cabGrace = Math.max(0, S.cabGrace - dt); return; }   // 刚进柜转身的短缓冲
  if (S.cabInside < 0) S.cabGrace = 0;
  var fwd = (keys.w || keys.ArrowUp ? 1 : 0) - (keys.s || keys.ArrowDown ? 1 : 0);
  var str = (keys.d || keys.ArrowRight ? 1 : 0) - (keys.a || keys.ArrowLeft ? 1 : 0);
  var dx = Math.sin(S.yaw) * fwd + Math.cos(S.yaw) * str;
  var dz = -Math.cos(S.yaw) * fwd + Math.sin(S.yaw) * str;
  if (dx || dz) { var l = Math.hypot(dx, dz); dx /= l; dz /= l; }
  var sp = 4.6 * dt, nx = S.player.x + dx * sp, nz = S.player.z + dz * sp;
  var z0 = S.zone;
  // 柜内狭小空间：可在左右侧板 / 背板 / 柜门之间小步走动（内缩玩家半径 0.25）
  // 隐藏门打开时中间柜能从背板穿出去，柜内 z 上限放宽到 10.6
  var inCab = (S.cabInside >= 0 && z0 === 'classroom');
  if (inCab) {
    var cbx = cabinets[S.cabInside].x;
    nx = clamp(nx, cbx - 1.0, cbx + 1.0);
    nz = clamp(nz, S.cabOpen === S.cabInside ? 8.6 : 9.05,
               (S.hiddenDoors[S.cabInside]) ? 10.6 : 9.55);
  }
  if (z0 === 'classroom') {
    if (hiddenPassIdx(nx) >= 0) {
      nz = clamp(nz, -9.5, 10.9);                // 任一已打开的隐藏门通道：走到墙外
      if (nz > 10.4) { setZone('outside'); }
    } else nz = clamp(nz, -9.5, 9.5);           // 前墙（黑板）、后墙
    if (S.zone === 'outside') { /* 从隐藏门走到了教室后方平地 */ }
    else if (nx > 7.55 && canPassDoor(nz)) setZone('outside');
    else nx = clamp(nx, -7.5, 7.5);
  } else if (z0 === 'office') {
    nx = clamp(nx, -3.85, 3.85);
    if (S.officeDoor && Math.abs(nx) < 1.0) {
      nz = clamp(nz, -18.2, -10.55);
      if (nz < -17.7) { setZone('outside'); nz = -17.9; }
    } else nz = clamp(nz, -17.35, -10.55);
  } else {   // 室外平地：可绕着教室和办公室走，但不能穿墙进去
    nx = clamp(nx, -38, 38); nz = clamp(nz, -30, 22);   // -z 放宽到能走进小卖部（柜台在屋内）
    // 落入教室墙体区（后墙外表面 10.3 以内）时，只有从门洞 / 隐藏门跨进来才放行
    if (nx > -8.55 && nx < 8.55 && nz > -10.55 && nz < 10.3) {
      if (hiddenPassIdx(nx) >= 0 && S.player.z >= 10.3) {
        setZone('classroom'); nz = 9.4;
        subtitle('🚪 从隐藏门回到教室，落在后排柜子里；按 E 关门躲好，等下课再出去（走正门 / 后门回去都要抄家默）。', 6);
        toast('🚪 隐藏门回来 · 躲柜子里等下课');
      }
      else if (canPassDoor(nz) && S.player.x >= 8.3) { setZone('classroom'); nx = 7.45; }
      else { var qa = pushOutRect(nx, nz, S.player.x, S.player.z, -8.55, 8.55, -10.55, 10.3); nx = qa.x; nz = qa.z; }
    } else if (nx > -4.85 && nx < 4.85 && nz > -18.15 && nz < -10.55) {
      // 只有「从室外朝门里走」才进门；刚从办公室出来往 -z 走不会被拉回去
      if (S.officeDoor && Math.abs(nx) < 1.0 && S.player.z <= -17.7 && nz > S.player.z) { setZone('office'); nz = -17.2; }
      else { var qb = pushOutRect(nx, nz, S.player.x, S.player.z, -4.85, 4.85, -18.15, -10.55); nx = qb.x; nz = qb.z; }
    }
  }
  // 室外角落兜底：两个区域推出后若仍落在墙厚内，按墙体 AABB 再推到外表面之外
  if (S.zone === 'outside') { var qf = pushOutOfficeWalls(nx, nz); nx = qf.x; nz = qf.z; }
  // 课桌椅 / 柜板碰撞（只在教室内生效）
  if (S.zone === 'classroom') {
    var ox = S.player.x, oz = S.player.z;
    if (!blockedByDesk(nx, oz) && (inCab || !cabinetBlocksMove(ox, oz, nx, oz))) S.player.x = nx;
    if (!blockedByDesk(S.player.x, nz) && (inCab || !cabinetBlocksMove(S.player.x, oz, S.player.x, nz))) S.player.z = nz;
  } else {
    // 小卖部墙板不可穿透：分轴检测，沿墙走仍顺滑，撞墙则该轴不动
    var sox = S.player.x, soz = S.player.z;
    if (!shopBlocksMove(sox, soz, nx, soz)) S.player.x = nx;
    if (!shopBlocksMove(S.player.x, soz, S.player.x, nz)) S.player.z = nz;
  }
  // 是否站在某个柜子里（门开着才可能）；刚进去时转身面向柜门 / 教室
  var wasInside = S.cabInside;
  S.cabInside = -1;
  if (S.zone === 'classroom') for (var ci = 0; ci < cabinets.length; ci++) {
    if (Math.abs(S.player.x - cabinets[ci].x) < 1.05 && S.player.z > 8.95 && S.player.z < 9.6) S.cabInside = ci;
  }
  if (S.cabInside >= 0 && wasInside < 0) {
    // 刚进柜：站定在柜中央、转身面向柜门；之后可在柜内狭小空间小步走动
    if (!blockedByCabinet(S.player.x, 9.25)) {
      S.player.z = 9.25; syncPlayer();
      S.yaw = 0; S.pitch = 0.06; S.lookFront = false; S.cabGrace = 0.35;   // 短暂转身缓冲，仍按着方向键也不会立刻冲出柜
    } else S.cabInside = -1;
  }
  // 从柜口走出来时若已经上课，同样自动传送回座位（不再留在后排柜边被离座判定抓）
  var inHiddenPass = (hiddenPassIdx(S.player.x) >= 0);   // 正走在某个柜后隐藏门通道里
  if (wasInside >= 0 && S.cabInside < 0 && S.zone === 'classroom' && !inHiddenPass && S.period === 'class' && !S.busy && !autoWalk) {
    teleportToSeat();
    subtitle('✨ 上课时走出柜子，圆二船被自动传送回最后一排座位。', 4);
    toast('📦 上课出柜 · 自动传送回最后一排座位');
    teacherCatch('上课时间从柜子里出来？去抄家默！');
  }
  if (S.outside && S.period === 'break' && S.outsideCD <= 0 && (dx || dz)) {
    S.outsideCD = 4; S.stats.outsideTrips++; happy(2);
    subtitle('🌳 在外面平地上走动，真开心！开心值 +2', 4); toast('开心值 +2'); autoSave();
  }
  // 上课离座被老师看到
  if (S.phase === 'class' && S.period === 'class' && S.zone === 'classroom' && !inHiddenPass && !S.busy && !S.cabHidden && S.cabInside < 0) {
    var d = dist2(S.player.x, S.player.z, SEATS[MY_SEAT].x, SEATS[MY_SEAT].z);
    if (d > 1.3) {
      S.awayTime += dt;
      if (S.awayTime > 1.6) {
        S.awayTime = 0; subtitle('👀 舟土豆看见了：圆二船，上课不许离开座位！', 4);
        play('caught'); startCopy('caught');
      }
    } else S.awayTime = 0;
  }
}
var last = performance.now(), clock = 0;
function loop(now) {
  var raw = (now - last) / 1000; var dt = Math.min(0.25, raw); last = now;
  var frozen = S.paused || titleUI();   // 暂停 / 主页体系都冻结；玩游戏机时课堂/课间时间照常流逝
  if (!frozen) clock += dt;
  applyAudioVolume();   // 柜内音量实时跟随；不暂停/不重定位主音频
  // 玩游戏机时按现实秒持续涨开心值（+2 / 秒），与按游戏分钟的 +5 叠加，静默不弹提示
  if (S.miniGame && !S.paused && S.phase !== 'gameover') {
    S.happy = clamp(S.happy + 2 * dt, 0, 100);
    if (!S.miniHappyT || clock - S.miniHappyT > 0.4) { S.miniHappyT = clock; updateHUD(); }
  }
  update3D(frozen ? 0 : dt, clock);
  syncTouchUI();
  requestAnimationFrame(loop);
  if (frozen || S.phase === 'menu' || S.phase === 'gameover') return;   // 暂停：时间、移动、动画全冻结
  // 体力耗尽：每现实秒生命值 −3（不是直接失败）；睡觉/下课恢复体力后解除
  if (S.exhausted) {
    S.exhaustAcc += dt;
    while (S.exhaustAcc >= 1 && S.phase !== 'gameover') { S.exhaustAcc -= 1; hp(-3); stamina(0.5); }   // 力竭时按现实秒回体力 +0.5
  }
  // 水枪：按住左键每 100 毫秒喷一次（2 毫升 / 次）；台词冷却与云存档节流都按现实秒走
  if (wipeCD > 0) wipeCD = Math.max(0, wipeCD - dt);
  if (sprayOn && canSpray()) {
    var sn = performance.now();
    sprayAcc += Math.min(0.5, (sn - sprayLast) / 1000);   // 真实 100 毫秒一档，不受渲染帧率影响
    sprayLast = sn;
    while (sprayAcc >= SPRAY_STEP && sprayOn) { sprayAcc -= SPRAY_STEP; sprayTick(); }
    if (spraySaveAcc >= 1) { autoSave(); spraySaveAcc = 0; }
  } else { sprayOn = false; sprayAcc = 0; }
  // 饮水机灌水：5 秒匀速灌到 1500 毫升，进行中背包/制作面板实时刷新水量
  if (S.waterFill) {
    S.waterFill.t += dt;
    S.water = clamp(Math.round(WATER_CAP * Math.min(1, S.waterFill.t / 5)), 0, WATER_CAP);
    if (bagOpen()) renderBag();
    if (craftShowing()) renderCraft();
    if (S.waterFill.t >= 5) {
      S.waterFill = null; S.water = WATER_CAP;
      renderBag(); renderCraft(); autoSave();
      subtitle('🚰 水杯灌满了！现在有 1.5 升水，制作物品会按配方消耗毫升数。', 4);
      toast('🥛 水杯灌满 · 1500 毫升');
    }
  }
  // 单双杠锻炼动画推进
  if (S.exercise) {
    S.exercise.t += dt;
    if (S.exercise.t >= S.exercise.dur) finishExercise();
  }
  if (S.phase !== 'pause') {
    if (S.phase === 'sleep' && S.sleepFast) {
      // 唯一的加速入口：8 秒 / 15 秒的睡眠内快进若干游戏分钟
      var sf = S.sleepFast; sf.acc += dt;
      var want = Math.floor(sf.acc / sf.step);
      while (sf.done < want && S.phase === 'sleep') { sf.done++; gameMinute(); }
      if (S.phase === 'sleep' && sf.acc >= Math.min(4, Math.max(1.2, sf.seconds * 0.4))) $('subText').classList.remove('on');
      if (S.sleepFast === sf && sf.acc >= sf.seconds && S.phase === 'sleep') wakeUp(false);
    } else {
      S.minAcc += Math.min(0.3, raw);
      while (S.minAcc >= MIN_SEC && S.phase !== 'sleep') { S.minAcc -= MIN_SEC; gameMinute(); }
    }
    // 空格跳跃：简单重力，落地自动归零（暂停时整段不执行，跳跃也冻结）
    if (S.jumpY > 0 || S.jumpV > 0) {
      S.jumpV -= 13 * dt; S.jumpY += S.jumpV * dt;
      if (S.jumpY <= 0) { S.jumpY = 0; S.jumpV = 0; }
    }
    movePlayer(dt);
  }
  var eh = $('eHint');
  if (eh) {
    var txt = eActionText();
    if (eh.dataset.act !== txt) { eh.dataset.act = txt; eh.innerHTML = '<kbd>E</kbd> ' + txt; }
    eh.style.display = txt ? '' : 'none';
  }
  var ih = $('interactHint');
  if (ih) {
    var cabAim = aimedCabinet(), nb = nearBar(), ao = aimedOutsideTarget();
    if (nb >= 0) { ih.style.display = 'block'; ih.textContent = '🏋 按 E ' + bars[nb].name + '锻炼（开心值 +5 / 体力 −1）'; }
    else if (aimedChalkBox()) { ih.style.display = 'block'; ih.textContent = teacherInOffice()
      ? '🖍 舟土豆在办公室里，现在不敢拿粉笔' : '🖍 按 E 从粉笔盒拿一根粉笔（可堆叠）'; }
    else if (ao === 'dispenser') { ih.style.display = 'block'; ih.textContent = S.waterFill
      ? '🚰 正在灌水……5 秒后灌满 1.5 升' : '🚰 按 E 用饮水机给水杯灌水（5 秒灌满）'; }
    else if (ao === 'trash') { ih.style.display = 'block'; ih.textContent = '🗑 按 E ' + trashHint(true); }
    else if (ao === 'shop') { ih.style.display = 'block'; ih.textContent = '🏪 按 E 在小卖部收银台买曲奇饼干 / 棒棒糖 / 可乐 / 能量棒'; }
    else if (aimedOwnDesk()) { ih.style.display = 'none'; }
    else if (ao === 'sewer') { ih.style.display = 'block'; ih.textContent = '🕳 按 E 翻找下水道（更大概率只捞到包装袋）'; }
    else if (aimedDesk() >= 0) { ih.style.display = 'block'; ih.textContent = '🪙 按 E 翻翻同学的课桌找零钱'; }
    else if (aimedHiddenDoor()) { ih.style.display = 'block'; ih.textContent = '🚪 按 E ' + hiddenDoorHint(); }
    else if (S.cabHidden) { ih.style.display = 'block'; ih.textContent = S.period === 'class'
      ? '📦 躲在小柜里 · WASD 可小步挪动；按 Z 一键睡到下课，或转身目视柜后那面墙按 E 推开；出柜会被罚抄并回座'
      : '📦 躲在小柜里（每分钟 −1 体力）· WASD 可小步挪动，按 E 开门出来'; }
    else if (S.zone === 'office' && S.gamepadLost && aimedGamepad()) { ih.style.display = 'block';
      ih.textContent = S.period === 'break' ? '🎮 舟土豆在办公室里，现在不敢拿游戏机'
        : '🎮 准星对着桌上的游戏机 · 按 E 拿回来'; }
    else if (nearOfficeDoor()) { ih.style.display = 'block'; ih.textContent = '🚪 按 E ' + (S.officeDoor ? '关上' : '打开') + '老师办公室的门'; }
    else if (S.cabInside >= 0 && S.cabOpen === S.cabInside) { ih.style.display = 'block'; ih.textContent = '📦 按 E 关上柜门躲在里面'; }
    else if (cabAim >= 0) { ih.style.display = 'block'; ih.textContent = S.period === 'class'
      ? (S.cabOpen === cabAim ? '📦 按 E 关上柜门 ⚠ 上课开柜会被罚抄' : '📦 按 E 打开柜子 ⚠ 上课开柜会被罚抄')
      : (S.cabOpen === cabAim ? '📦 按 E 关上柜门' : '📦 按 E 打开柜子（进去后按 E 关门躲起来）'); }
    else {
    ih.textContent = '';   // 上课不能翻同学课桌时，别把上一次的「翻翻同学的课桌」留在提示里
    var nearDoor = S.period === 'break' && !busyLike() && !document.querySelector('.panel.show') &&
      (dist2(S.player.x, S.player.z, 7.4, -7.5) < 4.5 || dist2(S.player.x, S.player.z, 7.4, 7.5) < 4.5);
    ih.style.display = nearDoor ? 'block' : 'none';
    if (nearDoor) ih.textContent = S.doorOpen ? '🚪 按 E 关上前后门' : '🚪 按 E 打开前后门';
    else if (hasWaterGun() && !S.paused && !S.miniGame && !busyLike()) {
      ih.style.display = 'block';
      ih.textContent = S.colaMode
        ? '🥤 点击 / 按住鼠标左键喷可乐（100 毫秒消耗 2 毫升）· 可乐 ' + S.cola + ' / ' + COLA_CAP + ' 毫升'
        : '💦 点击 / 按住鼠标左键喷水（100 毫秒消耗 2 毫升）· 水杯 ' + S.water + ' / ' + WATER_CAP + ' 毫升';
    }
    }
  }
}

/* ============================ UI 绑定 ============================ */
function bind() {
  // 卷子 / 试卷浮层自身的滚轮监听：即使事件不冒泡到 window 也能滚全文，
  // 并 stopPropagation 避免与 window 兜底重复滚动；滚轮绝不操作角色 / 指针 / 视野
  ['paperView', 'examPaperView', 'sheetView'].forEach(function (id) {
    var el = $(id); if (!el) return;
    el.addEventListener('wheel', function (e) {
      if (!el.classList.contains('show')) return;
      e.preventDefault(); e.stopPropagation(); e.__sheetHandled = true;
      var sh = el.querySelector('.sheet');
      if (sh) sh.scrollTop += e.deltaY;
    }, { passive: false });
  });
  $('sleepFade').onclick = function () { if (S.phase === 'sleep' && !S.paused) wakeUp(true); };
  $('paperView').onclick = function (e) { if (e.target === this && !S.paused) closePaperView(); };
  $('examPaperView').onclick = function (e) {
    if (e.target === this && !S.paused) { closePaperView(); return; }
    var o = e.target && e.target.closest ? e.target.closest('.exopt') : null;
    if (o) chooseExam(+o.getAttribute('data-q'), +o.getAttribute('data-c'));
  };
  $('btnExamSubmit').onclick = submitExamPaper;
  $('sheetView').onclick = function (e) { if (e.target === this && !S.paused) closeSheetView(); };
  $('btnSheetClose').onclick = closeSheetView;
  $('btnSheetDiscard').onclick = function () { if (sheetShowingId) discardBagItem(sheetShowingId); };
  $('btnScoreClose').onclick = function () { showPanel(null); };
  var cv = renderer.domElement, dragging = false;
  cv.addEventListener('click', function () {
    if (IS_TOUCH) return;   // 触屏设备不请求指针锁，视角靠右侧拖动
    if (S.paused || document.querySelector('.panel.show') || busyLike() || paperOpen() || bagOpen() || S.phase === 'menu' || S.phase === 'gameover') return;
    try { cv.requestPointerLock(); } catch (e) {}
  });
  cv.addEventListener('mousedown', function (e) {
    dragging = true;
    if (e.button !== 0 || !canSpray()) return;
    if (S.water < SPRAY_ML) { toast('🥛 水杯没水了，去垃圾桶旁的饮水机按 E 灌水'); return; }
    sprayOn = true; sprayAcc = 0; sprayLast = performance.now(); sprayTick();   // 单击至少喷一次（100 毫秒 / 2 毫升）
  });
  addEventListener('mouseup', function () {
    dragging = false; sprayOn = false; sprayAcc = 0;
    if (spraySaveAcc > 0) { autoSave(); spraySaveAcc = 0; }
  });
  addEventListener('mousemove', function (e) {
    if (IS_TOUCH) return;   // 触屏视角由 #lookZone 的 pointer 事件接管，避免兼容鼠标事件双倍转视角
    var locked = document.pointerLockElement === cv;
    if (S.paused || (!locked && !dragging) || document.querySelector('.panel.show') || busyLike() || paperOpen() || bagOpen()) return;
    S.yaw += (e.movementX || 0) * 0.0026;   // 鼠标往右 → 视角往右；往左 → 视角往左
    S.pitch = clamp(S.pitch - (e.movementY || 0) * 0.0022, -0.75, 0.6);
  });
  $('btnStart').onclick = function () { titlePick(0); };
  $('btnLoadStart').onclick = function () { titlePick(1); };
  $('btnIntro').onclick = function () { titlePick(2); };
  $('btnIntroClose').onclick = backToTitle;
  if (titleShowing()) document.body.classList.add('title-mode');   // 启动即在主页：隐藏 HUD / toast 等
  (function () {
    var a = document.querySelectorAll('#titleOpts .title-opt');
    for (var i = 0; i < a.length; i++) (function (n) {
      a[n].addEventListener('mouseenter', function () { titleSel = n; renderTitle(); });
    })(i);
  })();
  $('btnAnswer').onclick = function () { answerQuiz($('quizInput').value); };
  $('btnUnknown').onclick = function () { answerQuiz('不知道'); };
  $('quizInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') answerQuiz($('quizInput').value); e.stopPropagation(); });
  $('btnCopyDone').onclick = finishCopy;
  $('btnCopySleep').onclick = function () { doSleep(true); };
  $('btnWake').onclick = function () { wakeUp(true); };
  $('btnSave').onclick = function () { doSave(false); };
  $('btnLoad').onclick = doLoad;
  $('btnDelete').onclick = doDelete;
  $('btnExport').onclick = doExport;
  $('btnImport').onclick = function () { $('importFile').click(); };
  $('importFile').onchange = function (e) {
    var f = e.target.files[0]; if (!f) return;
    var rd = new FileReader(); rd.onload = function () {
      try {
        var d = JSON.parse(rd.result); S.slot = $('slotInput').value.trim() || f.name.replace(/\.json$/, '');
        if (S.cloud) { fetch('api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slot: S.slot, data: d }) }); }
        else { localStorage.setItem('ydc_' + S.slot, JSON.stringify(d)); var n = localSlots(); if (n.indexOf(S.slot) < 0) { n.push(S.slot); localStorage.setItem('ydc_slots', JSON.stringify(n)); } }
        toast('导入成功：' + S.slot); refreshSlots();
      } catch (er) { toast('JSON 解析失败'); }
    }; rd.readAsText(f);
  };
  $('btnNewSlot').onclick = function () {
    var v = $('slotInput').value.trim(); if (!v) { toast('请输入存档名字'); return; }
    S.slot = v; updateHUD(); doSave(false);
  };
  $('btnCloseSave').onclick = function () {
    if (S.phase === 'gameover') showPanel('overPanel');
    else backToTitle();
  };
  $('btnRestart').onclick = function () {
    S.hp = 100; S.happy = 100; S.stamina = 100; S.focus = false; S.paused = false; S.sleepiness = 0; S.knownProgress = null; S.jumpY = 0; S.jumpV = 0;
    S.miniGame = false; S.gamepadLost = false; miniApp = ''; homeSel = 0; renderHome();
    if ($('miniLayer')) { $('miniLayer').classList.remove('show'); $('miniFrame').src = 'about:blank'; $('switchHome').classList.add('show'); }
    S.classNo = 1; S.minutesLeft = 40; S.progress = 1; S.breakLeft = BREAK_MIN;
    S.player.x = SEATS[MY_SEAT].x; S.player.z = SEATS[MY_SEAT].z; setZone('classroom'); S.doorOpen = false;
    S.stats = { quizzes: 0, correct: 0, copies: 0, knocks: 0, sleeps: 0, outsideTrips: 0, falls: 0 };
    S.busy = false; S.awayTime = 0; S.slot = S.slot; S.lessonPlan = makeLessonPlan();
    S.cabOpen = -1; S.cabInside = -1; S.cabHidden = false; S.cabLock = false; syncCabinets(); updateHUD(); startGame(false);
  };
  $('btnOverLoad').onclick = function () { showPanel('savePanel'); refreshSlots(); };
  addEventListener('keydown', function (e) {
    var tk = (e.key || '').toLowerCase();
    // 存档面板的 Esc 一律返回主页（S.paused 时也要先于下面的冻结分支处理）
    if ($('savePanel').classList.contains('show') && tk === 'escape') { e.preventDefault(); backToTitle(); return; }
    // 主页 / 介绍：方向键选择、Enter / Space 确认、鼠标点击；期间屏蔽全部游戏按键
    if (introShowing()) {
      if (tk === 'escape' || tk === 'enter') { e.preventDefault(); backToTitle(); }
      return;
    }
    if (titleShowing()) {
      if (tk === 'arrowup' || tk === 'arrowleft') { e.preventDefault(); titleMove(-1); }
      else if (tk === 'arrowdown' || tk === 'arrowright') { e.preventDefault(); titleMove(1); }
      else if (tk === 'enter' || tk === ' ') { e.preventDefault(); activateTitle(titleSel); }
      return;   // 主页上按 Esc 已是主页，不做任何事
    }
    // 玩游戏机时主游戏输入全屏蔽：Esc 收起、Home 回主页、主页时方向/确认键选游戏
    if (S.miniGame) {
      if (e.key === 'Escape') closeMiniGame();
      else if (e.code === 'Home' || e.key === 'Home') goSwitchHome();
      else if (homeShowing()) {
        miniKeyFx(e.code, true);
        setTimeout(function (c) { miniKeyFx(c, false); }, 130, e.code);
        homeKey(e.code || e.key);
      }
      else if (sdRunning()) { miniSynth(e.code, true); }   // 键盘也能操作 SD 卡里运行的 html
      return;
    }
    if (S.paused) { if (e.key === 'Escape') togglePause(); return; }   // 暂停：除 Esc 继续外冻结全部按键
    if (shopOpen()) { if (k === 'escape') closeShop(); return; }
    if (S.phase === 'copy' && $('copyPanel').classList.contains('show')) {
      if (e.key.toLowerCase() === 'z') { doSleep(true); return; }   // 抄写时 Z = 趴下睡觉
      copyKey(e); return;
    }
    if (S.phase === 'sleep') { wakeUp(true); return; }
    if (e.target && e.target.tagName === 'INPUT') return;
    var k = e.key.toLowerCase();
    if (k === 'b' && !paperOpen() && !(S.period === 'exam' && S.phase === 'exam')) { toggleBag(); return; }
    if (sheetOpen()) {   // 完成的试卷界面：滚轮/鼠标自由，键盘只用于收起，绝不操作角色
      if (k === 'escape') closeSheetView();
      else if (k === 'b') { closeSheetView(); closeBag(); }
      return;
    }
    if (bagOpen()) {
      if (k === 'escape') { if (craftShowing()) closeCraft(); else closeBag(); }
      return;
    }
    // 考试期间只要试图移动 / 跳跃就判作弊（试卷界面里按方向键同样如此）
    if (S.period === 'exam' && S.phase === 'exam' && !S.paused &&
        ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].indexOf(k) >= 0) {
      e.preventDefault();
      subtitle('🥔 舟土豆：考试乱动，判作弊！', 6); toast('📝 考试作弊 · 游戏失败');
      gameOver('📝 考试作弊：考试时离开座位乱动，被舟土豆当场判为作弊，游戏失败');
      return;
    }
    // 考试试卷界面里 F（警告）/ P（作弊判定）/ Z（强制交卷睡觉）仍要生效，不被浮层吞掉
    if (S.period === 'exam' && S.phase === 'exam' && !S.paused) {
      if (k === 'f') { doKnock(); return; }
      if (k === 'p') { openMiniGame(); return; }
      if (k === 'z') { doSleep(); return; }
    }
    // 卷子界面：只留 V / Esc 收起；空格 / 方向键交还浏览器滚动全文，不触发跳跃等游戏动作
    if (paperOpen() && k !== 'escape' && k !== 'v') return;
    keys[e.key] = true;
    if (k === 'f') doKnock();
    if (k === 'z') doSleep();
    if (k === 'e') doDoor();
    if (k === 'g') toggleFocus();
    if (k === 'q') skipBreak();
    if (k === 'v') togglePaperView();
    if (k === 'p') openMiniGame();
    if (k === ' ') doJump();
    if (k === 'escape') {
      if ($('savePanel').classList.contains('show')) { backToTitle(); return; }
      if (paperOpen()) { closePaperView(); return; }
      goHome();
    }
    if ([' ','arrowup','arrowdown','arrowleft','arrowright'].indexOf(e.key.toLowerCase()) >= 0) e.preventDefault();
  });
  addEventListener('keyup', function (e) { keys[e.key] = false; if (S.miniGame) { if (sdRunning()) miniSynth(e.code, false); miniKeyFx(e.code, false); } });
  initTouch(cv);
}



/* ============================ 触屏支持（仅移动设备启用） ============================ */
function syncTouchUI() {
  var el = $('touchUI'); if (!el) return;
  var hide = !IS_TOUCH || titleUI() || S.miniGame || bagOpen() || shopOpen() ||
    paperOpen() || sheetOpen() || !!document.querySelector('.panel.show') ||
    S.phase === 'menu' || S.phase === 'gameover';
  if (hide !== el.classList.contains('hidden')) el.classList.toggle('hidden', hide);
}
function initTouch(cv) {
  if (!IS_TOUCH) return;
  document.body.classList.add('touch-mode');
  var zone = $('joyZone'), base = $('joyBase'), knob = $('joyKnob');
  var jId = null, jcx = 0, jcy = 0, LIM = 42;
  function setJoy(dx, dy) {
    var l = Math.hypot(dx, dy);
    if (l > LIM) { dx *= LIM / l; dy *= LIM / l; }
    knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    var nx = dx / LIM, ny = dy / LIM, th = 0.28;
    keys.w = keys.a = keys.s = keys.d = false;
    if (ny < -th) keys.w = true;
    if (ny > th) keys.s = true;
    if (nx < -th) keys.a = true;
    if (nx > th) keys.d = true;
  }
  if (zone && base && knob) {
    zone.addEventListener('pointerdown', function (e) {
      if (jId !== null) return;
      jId = e.pointerId; jcx = e.clientX; jcy = e.clientY;
      base.style.left = jcx + 'px'; base.style.top = jcy + 'px';
      base.classList.add('on'); setJoy(0, 0);
      try { zone.setPointerCapture(e.pointerId); } catch (x) {}
      e.preventDefault();
    });
    zone.addEventListener('pointermove', function (e) {
      if (e.pointerId !== jId) return;
      setJoy(e.clientX - jcx, e.clientY - jcy); e.preventDefault();
    });
    function joyEnd(e) {
      if (e.pointerId !== jId) return;
      jId = null; base.classList.remove('on'); setJoy(0, 0);
    }
    zone.addEventListener('pointerup', joyEnd);
    zone.addEventListener('pointercancel', joyEnd);
  }
  var look = $('lookZone'), lId = null, lx = 0, ly = 0;
  if (look) {
    look.addEventListener('pointerdown', function (e) {
      if (lId !== null) return;
      lId = e.pointerId; lx = e.clientX; ly = e.clientY;
      try { look.setPointerCapture(e.pointerId); } catch (x) {}
    });
    look.addEventListener('pointermove', function (e) {
      if (e.pointerId !== lId) return;
      var dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX; ly = e.clientY;
      if (S.paused || titleUI() || S.miniGame || busyLike() ||
          document.querySelector('.panel.show') || paperOpen() || bagOpen()) return;
      S.yaw += dx * 0.005;
      S.pitch = clamp(S.pitch - dy * 0.004, -0.75, 0.6);
      e.preventDefault();
    });
    function lookEnd(e) { if (e.pointerId === lId) lId = null; }
    look.addEventListener('pointerup', lookEnd);
    look.addEventListener('pointercancel', lookEnd);
  }
  // 动作按钮：复用既有键盘动作函数，不改动任何游戏逻辑
  var acts = {
    tE: doDoor, tJump: doJump, tBag: toggleBag, tHome: goHome,
    tPaper: togglePaperView, tMini: openMiniGame, tF: doKnock,
    tZ: doSleep, tG: toggleFocus, tQ: skipBreak
  };
  Object.keys(acts).forEach(function (id) {
    var b = $(id); if (b) b.addEventListener('click', function (e) { e.preventDefault(); acts[id](); });
  });
  var more = $('tMore'), pane = $('touchMore');
  if (more && pane) more.addEventListener('click', function (e) {
    e.preventDefault(); pane.classList.toggle('on');
  });
  // 喷水：按住 = 合成 canvas mousedown，松开 = 合成 window mouseup，完整复用既有喷水节奏与拦截条件
  var sp = $('tSpray');
  if (sp && cv) {
    sp.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      cv.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      try { sp.setPointerCapture(e.pointerId); } catch (x) {}
    });
    function sprayEnd(e) { e.preventDefault(); window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); }
    sp.addEventListener('pointerup', sprayEnd);
    sp.addEventListener('pointercancel', sprayEnd);
  }
}

/* ============================ 背包（B 打开） ============================ */
/* 可制作配方表：cost 为消耗的材料，need 为必须持有但不消耗的工具/材料，water 为消耗的水（毫升） */
/* 制作链物品图标：自绘 SVG，和圆规一样放进背包格 / 制作列表 */
var CUBE_PATH = '<path d="M32 8 L56 22 L32 36 L8 22 Z" fill="#ffffff" stroke="#aeb8c4" stroke-width="2"/>' +
  '<path d="M8 22 L32 36 L32 56 L8 42 Z" fill="#eef2f6" stroke="#aeb8c4" stroke-width="2"/>' +
  '<path d="M56 22 L32 36 L32 56 L56 42 Z" fill="#dbe3ec" stroke="#aeb8c4" stroke-width="2"/>';
var ITEM_SVGS = {
  chalk_block: '<svg class="item-svg" viewBox="0 0 64 64" aria-label="白色立方体（粉笔块）">' + CUBE_PATH + '</svg>',
  mold_body: '<svg class="item-svg mold-big" viewBox="0 0 64 64" aria-label="白色立方体（水枪体模具，较大）">' + CUBE_PATH + '</svg>',
  mold_barrel: '<svg class="item-svg mold-small" viewBox="0 0 64 64" aria-label="白色立方体（水枪管模具）">' + CUBE_PATH + '</svg>',
  gun_body: '<svg class="item-svg" viewBox="0 0 64 64" aria-label="水枪体（没有枪管的水枪）">' +
    '<path d="M8 18 H38 V32 H30 L28 54 H19 L17 32 H8 Z" fill="#45b8ea" stroke="#26506b" stroke-width="2" stroke-linejoin="round"/>' +
    '<rect x="11" y="21" width="21" height="5" rx="2" fill="#bdeaff"/>' +
    '<path d="M30 32 H37 V39 H31 Z" fill="none" stroke="#26506b" stroke-width="2"/>' +
    '<circle cx="34" cy="25" r="3" fill="#ff5b6e"/></svg>',
  gun_barrel: '<svg class="item-svg" viewBox="0 0 64 64" aria-label="水枪管（空心管子）">' +
    '<rect x="9" y="24" width="46" height="16" rx="3" fill="#cfdce8" stroke="#7a8b9c" stroke-width="2"/>' +
    '<rect x="26" y="24" width="4" height="16" fill="#9fb3c4" opacity=".8"/>' +
    '<ellipse cx="9" cy="32" rx="5" ry="8" fill="#eef4f8" stroke="#7a8b9c" stroke-width="2"/>' +
    '<ellipse cx="9" cy="32" rx="2.2" ry="4" fill="#5d6f80"/>' +
    '<ellipse cx="55" cy="32" rx="5" ry="8" fill="#dbe7f0" stroke="#7a8b9c" stroke-width="2"/></svg>',
  wrapper: '<svg class="item-svg" viewBox="0 0 64 64" aria-label="空零食包装袋（皱褶的铝箔袋）">' +
    '<path d="M16 12 L48 12 L46 52 L18 52 Z" fill="#e8b45a" stroke="#a9742f" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M16 12 L20 9 L24 12 L28 9 L32 12 L36 9 L40 12 L44 9 L48 12" fill="none" stroke="#a9742f" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M18 52 L46 52" stroke="#a9742f" stroke-width="3" stroke-linecap="round"/>' +
    '<path d="M16 14 L18 50" stroke="#ffffff" stroke-width="1.5" opacity=".45"/>' +
    '<path d="M22 18 Q32 22 42 18" fill="none" stroke="#f6dca6" stroke-width="2" opacity=".85"/>' +
    '<path d="M20 40 L30 38 M34 44 L44 41" stroke="#c98d3c" stroke-width="2" opacity=".7"/>' +
    '<rect x="24" y="26" width="16" height="10" rx="2" fill="#e74c3c" opacity=".85"/>' +
    '<path d="M27 31 H37" stroke="#ffe6a0" stroke-width="2" stroke-linecap="round"/></svg>',
  water_gun: '<svg class="item-svg" viewBox="0 0 64 64" aria-label="水枪">' +
    '<rect x="38" y="24" width="19" height="7" rx="3" fill="#7fc4e8" stroke="#26506b" stroke-width="2"/>' +
    '<ellipse cx="57" cy="27.5" rx="3" ry="3.5" fill="#e8f6ff" stroke="#26506b" stroke-width="1.5"/>' +
    '<path d="M8 18 H40 V33 H30 L28 54 H19 L17 33 H8 Z" fill="#45b8ea" stroke="#26506b" stroke-width="2" stroke-linejoin="round"/>' +
    '<rect x="11" y="21" width="21" height="5" rx="2" fill="#bdeaff"/>' +
    '<path d="M30 33 H37 V40 H31 Z" fill="none" stroke="#26506b" stroke-width="2"/>' +
    '<circle cx="34" cy="26" r="3" fill="#ff5b6e"/>' +
    '<path d="M60 14 Q64 19 60 23 Q56 19 60 14 Z" fill="#45b8ea"/></svg>'
};
var CRAFT_RECIPES = [
  { id: 'chalk_block', icon: ITEM_SVGS.chalk_block, name: '粉笔块', desc: '4 根粉笔 · 背包里要有空塑料瓶 · 消耗 100 毫升水',
    cost: [['chalk', 4]], need: ['bottle'], water: 100 },
  { id: 'mold_body', icon: ITEM_SVGS.mold_body, name: '水枪体模具', desc: '消耗 2 个粉笔块（模具制作后留在背包里）',
    cost: [['chalk_block', 2]] },
  { id: 'mold_barrel', icon: ITEM_SVGS.mold_barrel, name: '水枪管模具', desc: '消耗 1 个粉笔块（模具制作后留在背包里）',
    cost: [['chalk_block', 1]] },
  { id: 'gun_body', icon: ITEM_SVGS.gun_body, name: '水枪体', desc: '使用水枪体模具 + 消耗 1 个空塑料瓶 · 需放大镜聚光加热',
    cost: [['bottle', 1]], need: ['mold_body', 'magnifier'] },
  { id: 'gun_barrel', icon: ITEM_SVGS.gun_barrel, name: '水枪管', desc: '使用水枪管模具 + 消耗 1 个空塑料瓶 · 需放大镜聚光加热',
    cost: [['bottle', 1]], need: ['mold_barrel', 'magnifier'] },
  { id: 'water_gun', icon: ITEM_SVGS.water_gun, name: '水枪', desc: '1 个水枪体 + 1 个水枪管（点击 / 按住鼠标喷水，每 100 毫秒消耗 2 毫升水）',
    cost: [['gun_body', 1], ['gun_barrel', 1]] }
];
/* 这条制作链里：除水枪和模具外都可堆叠；除水枪外都可丢弃 */
var STACKABLE = { bottle: 1, chalk: 1, chalk_block: 1, gun_body: 1, gun_barrel: 1,
  coin: 1, wrapper: 1, snack: 1, energy_bar: 1, lollipop: 1 };
var CRAFT_IDS = CRAFT_RECIPES.map(function (r) { return r.id; });
function isStackable(id) { return !!STACKABLE[id]; }
function isDroppable(id) {
  if (id === 'bottle' || id === 'chalk' || !!findSheet(id) ||
      id === 'wrapper' || id === 'snack' || id === 'energy_bar' || id === 'lollipop' || isColaBottle(id)) return true;
  return CRAFT_IDS.indexOf(id) >= 0 && id !== 'water_gun';
}
function isColaBottle(id) { return typeof id === 'string' && /^cola:\d+$/.test(id); }
function coinCount() { return stackCount('coin'); }
function stackCount(id) {
  var n = 0; (S.bag || []).forEach(function (x) { if (x === id) n++; }); return n;
}
function consumeItem(id, n) {
  for (var k = 0; k < n; k++) {
    var i = S.bag.lastIndexOf(id); if (i < 0) return;
    S.bag.splice(i, 1);
  }
}
function craftRecipe(id) {
  for (var i = 0; i < CRAFT_RECIPES.length; i++) if (CRAFT_RECIPES[i].id === id) return CRAFT_RECIPES[i];
  return null;
}
function itemName(id) { var it = bagItemInfo(id); return it ? it.name : id; }
function craftStatus(r) {
  var miss = [];
  (r.cost || []).forEach(function (c) {
    var have = stackCount(c[0]);
    if (have < c[1]) miss.push(itemName(c[0]) + ' ' + have + '/' + c[1]);
  });
  (r.need || []).forEach(function (id) { if (stackCount(id) < 1) miss.push('需持有' + itemName(id)); });
  if (r.water && S.water < r.water) miss.push('水 ' + S.water + '/' + r.water + ' 毫升');
  return { ok: !miss.length, why: miss.join('、') };
}
function craftItem(id) {
  var r = craftRecipe(id); if (!r) return;
  var st = craftStatus(r);
  if (!st.ok) { toast('🔧 材料不足：' + st.why); return; }
  (r.cost || []).forEach(function (c) { consumeItem(c[0], c[1]); });
  if (r.water) S.water = Math.max(0, S.water - r.water);
  if (isStackable(id)) addStackItem(id); else addBagItem(id);
  renderCraft(); renderBag(); autoSave();
  toast('🔧 制作完成：' + r.name);
  subtitle('🔧 在背包里制作出了「' + r.name + '」' + (id === 'water_gun' ? '——点击 / 按住鼠标左键喷水，瞄着舟土豆滋她试试。' : '。'), 4);
}
function craftShowing() {
  var c = document.querySelector('#bagView .bag-card'); return !!(c && c.classList.contains('crafting'));
}
function renderCraft() {
  var l = $('craftList'); if (!l) return;
  var w = $('craftWater');
  if (w) w.textContent = '🥛 水杯：' + S.water + ' / ' + WATER_CAP + ' 毫升' + (S.waterFill ? '（正在灌水…）' : '');
  if (!CRAFT_RECIPES.length) {
    l.innerHTML = '<div class="craft-empty">🔧 目前还没有可以制作的东西。<br>以后有了配方，这里会列出材料和成品。</div>';
    return;
  }
  l.innerHTML = CRAFT_RECIPES.map(function (r) {
    var st = craftStatus(r), have = stackCount(r.id);
    return '<div class="craft-row' + (st.ok ? ' ready' : ' locked') + '"><span class="ci">' + (r.icon || '🔧') + '</span>' +
      '<span class="craft-info"><b>' + escHtml(r.name) + '</b><small>' + escHtml(r.desc) + '</small>' +
      '<small class="craft-state">' + (st.ok ? '✅ 材料齐了，可以制作' : '❌ 还缺：' + escHtml(st.why)) +
      (have ? '　·　已有 ×' + have : '') + '</small></span>' +
      '<button class="craft-do" data-craft="' + r.id + '"' + (st.ok ? '' : ' disabled') + '>制作</button></div>';
  }).join('');
}
function openCraft() {
  if (!bagOpen()) return;
  var c = document.querySelector('#bagView .bag-card'); if (!c) return;
  renderCraft(); c.classList.add('crafting');
}
function closeCraft() {
  var c = document.querySelector('#bagView .bag-card'); if (c) c.classList.remove('crafting');
}
var BAG_ITEMS = [
  { id: 'pen',      icon: '✏️', name: '笔',     desc: '写家默用的铅笔' },
  { id: 'ruler',    icon: '📏', name: '尺子',   desc: '画线格用' },
  { id: 'compass',  icon: '<svg class=\"compass-svg\" viewBox=\"0 0 64 64\" aria-label=\"圆规\"><circle cx=\"32\" cy=\"9\" r=\"4.5\" fill=\"#c0392b\"/><rect x=\"30.5\" y=\"11\" width=\"3\" height=\"6\" rx=\"1.5\" fill=\"#8f9bab\"/><circle cx=\"32\" cy=\"18\" r=\"4\" fill=\"#5b6b7a\" stroke=\"#37424f\" stroke-width=\"1.5\"/><line x1=\"30\" y1=\"20\" x2=\"18\" y2=\"54\" stroke=\"#7d8a99\" stroke-width=\"5\" stroke-linecap=\"round\"/><line x1=\"18\" y1=\"52\" x2=\"16\" y2=\"59\" stroke=\"#333\" stroke-width=\"2.4\" stroke-linecap=\"round\"/><line x1=\"34\" y1=\"20\" x2=\"47\" y2=\"50\" stroke=\"#7d8a99\" stroke-width=\"5\" stroke-linecap=\"round\"/><line x1=\"46\" y1=\"49\" x2=\"50\" y2=\"57\" stroke=\"#e3b25d\" stroke-width=\"4\" stroke-linecap=\"round\"/><line x1=\"49.5\" y1=\"56\" x2=\"51\" y2=\"59\" stroke=\"#2b2b2b\" stroke-width=\"2.4\" stroke-linecap=\"round\"/><path d=\"M 25 33 Q 32 36 39 32\" fill=\"none\" stroke=\"#c0392b\" stroke-width=\"1.6\" opacity=\".7\"/></svg>', name: '圆规',   desc: '画圆用的两脚规（针尖 + 铅笔）' },
  { id: 'magnifier',icon: '<svg class="item-svg compass-svg" viewBox="0 0 64 64" aria-label="放大镜"><circle cx="27" cy="25" r="15" fill="#cfeaf8" fill-opacity=".55" stroke="#8f9bab" stroke-width="4"/><path d="M17 20 Q24 13 34 16" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity=".85"/><line x1="38" y1="36" x2="55" y2="55" stroke="#8f9bab" stroke-width="7" stroke-linecap="round"/><line x1="38" y1="36" x2="55" y2="55" stroke="#e3b25d" stroke-width="3" stroke-linecap="round" opacity=".8"/></svg>', name: '放大镜', desc: '可以聚光加热物品' },
  { id: 'gamepad',  icon: '🎮', name: '游戏机', desc: '按 P 掏出来玩' },
  { id: 'sd',       icon: '💾', name: '联想 64GB A1 红色 SD 卡', desc: '联想 A1 红色 · 64GB' },
  { id: 'bottle',   icon: '🥤', name: '空塑料瓶', desc: '制作链材料：粉笔块与真零件都要用，可堆叠、可丢弃' },
  { id: 'cup',      icon: '🥛', name: '水杯',     desc: '容量 1.5 升，垃圾桶旁的饮水机可灌水' },
  { id: 'chalk',      icon: '🖍', name: '粉笔',       desc: '办公室粉笔盒里拿的，可堆叠、可丢弃' },
  { id: 'chalk_block',icon: ITEM_SVGS.chalk_block, name: '粉笔块',     desc: '4 根粉笔 + 空塑料瓶 + 100 毫升水制作，可堆叠、可丢弃' },
  { id: 'mold_body',  icon: ITEM_SVGS.mold_body, name: '水枪体模具', desc: '2 个粉笔块制作；做零件时的工具，不堆叠、可丢弃' },
  { id: 'mold_barrel',icon: ITEM_SVGS.mold_barrel, name: '水枪管模具', desc: '1 个粉笔块制作；做零件时的工具，不堆叠、可丢弃' },
  { id: 'gun_body',   icon: ITEM_SVGS.gun_body, name: '水枪体',     desc: '模具 + 空塑料瓶做出的真零件，可堆叠、可丢弃' },
  { id: 'gun_barrel', icon: ITEM_SVGS.gun_barrel, name: '水枪管',     desc: '模具 + 空塑料瓶做出的真零件，可堆叠、可丢弃' },
  { id: 'water_gun',  icon: ITEM_SVGS.water_gun, name: '水枪',       desc: '点击 / 按住鼠标左键喷水；每 100 毫秒消耗水杯 2 毫升。不可堆叠、不可丢弃' },
  { id: 'coin',       icon: '🪙', name: '零钱',     desc: '下水道或同学课桌里摸到的，小卖部买东西用；不可丢弃、可堆叠' },
  { id: 'wrapper',    icon: ITEM_SVGS.wrapper, name: '零食包装袋', desc: '下水道里捞出来的空袋子，没有任何用处，可丢弃、可堆叠' },
  { id: 'snack',      icon: '🍪', name: '曲奇饼干', desc: '小卖部买的，食用开心 +8 / 体力 +10，可丢弃、可堆叠' },
  { id: 'energy_bar', icon: '🍫', name: '能量棒',   desc: '小卖部买的，食用开心 +3 / 体力 +20，可丢弃、可堆叠' },
  { id: 'lollipop',   icon: '🍭', name: '棒棒糖',   desc: '小卖部买的，食用开心 +12 / 体力 +4，可丢弃、可堆叠' }
];
function defaultBag() { return ['pen', 'ruler', 'compass', 'magnifier', 'gamepad']; }
function bagOpen() { var b = $('bagView'); return !!(b && b.classList.contains('show')); }
function bagItemInfo(id) {
  var it = null;
  for (var i = 0; i < BAG_ITEMS.length; i++) if (BAG_ITEMS[i].id === id) it = BAG_ITEMS[i];
  if (it) {
    if (id === 'cup') return { id: id, icon: it.icon, name: it.name,
      desc: '已装 ' + S.water + ' / ' + WATER_CAP + ' 毫升' + (S.waterFill ? '（正在灌水…）' : ' · 去饮水机按 E 灌水') };
    return it;
  }
  if (isColaBottle(id)) return { id: id, icon: '🥤', name: '可乐',
    desc: '500 毫升塑料瓶装可口可乐，可饮用（开心 +5）、可丢弃，也能装进水枪喷射；无法堆叠' };
  var sh = findSheet(id);
  if (sh) return { id: id, icon: sh.kind === 'full' ? '📄' : '📝',
    name: sh.kind === 'full' ? '已完成的满分试卷' : '我完成的考试卷',
    desc: '第 ' + sh.examNo + ' 次考试 · ' + sh.score + ' 分' };
  return null;
}
function findSheet(id) {
  if (!id || id.indexOf('sheet:') !== 0) return null;
  for (var i = 0; i < (S.sheets || []).length; i++) if (S.sheets[i].id === id) return S.sheets[i];
  return null;
}
function renderBag() {
  var g = $('bagGrid'); if (!g) return;
  // 可堆叠物品（空塑料瓶 / 粉笔 / 粉笔块 / 零件）：背包数组里允许重复条目，渲染时合并成一格并显示 ×N 角标
  var ids = ['cup'];   // 水杯是背包界面固定格，永远显示水量
  S.bag.forEach(function (x) { if (ids.indexOf(x) < 0) ids.push(x); });
  g.innerHTML = ids.map(function (id) {
    var it = bagItemInfo(id);
    if (!it) return '';
    var n = isStackable(id) ? stackCount(id) : 1;
    var gone = (id === 'gamepad' && S.gamepadLost);
    var clickable = (id === 'gamepad' || id === 'sd' || id === 'cup' ||
                     CRAFT_IDS.indexOf(id) >= 0 || id === 'bottle' || !!findSheet(id) ||
                     id === 'coin' || id === 'wrapper' || id === 'snack' || id === 'energy_bar' || id === 'lollipop' || isColaBottle(id));
    var cls = 'bag-item' + (gone ? ' gone' : '') + (id === 'sd' ? ' sd' : '') +
      (id === 'bottle' ? ' bottle' : '') + (findSheet(id) ? ' sheet' : '') +
      (CRAFT_IDS.indexOf(id) >= 0 ? ' crafted' : '') + (clickable ? ' clickable' : '');
    var droppable = isDroppable(id);
    return '<div class="' + cls + '" data-id="' + id + '">' +
      (n > 1 ? '<i class="stack-n">×' + n + '</i>' : '') +
      '<div class="bi">' + it.icon + '</div><b>' + escHtml(it.name) + '</b><small>' +
      (gone ? '已被舟土豆没收' : escHtml(it.desc)) + '</small>' +
      ((id === 'snack' || id === 'energy_bar' || id === 'lollipop' || isColaBottle(id)) ? '<button class="drop use" data-use="' + id + '">' +
        (isColaBottle(id) ? '饮用' : '食用') + '</button>' : '') +
      (isColaBottle(id) && hasWaterGun()
        ? '<button class="drop spray" data-spray="' + id + '">' +
          (S.colaSrc === id && S.colaMode ? '💧 改回喷水' : '🥤 喷射可乐') + '</button>' : '') +
      (droppable ? '<button class="drop" data-drop="' + id + '">丢弃</button>' : '') +
      (isStackable(id) && n > 1 ? '<button class="drop" data-drop="' + id + '" data-all="1">全部丢弃</button>' : '') +
      '</div>';
  }).join('');
  var tip = $('bagTip');
  if (tip) tip.textContent = '水杯 1.5 升；曲奇饼干 / 棒棒糖 / 能量棒可食用、可乐可饮用；零钱不可丢弃；' +
    '点游戏机 / SD 卡 / 试卷打开对应界面，点「🔧 制作物品」看全部配方，' +
    '每瓶可乐格子上有「🥤 喷射可乐」开关。按 B / Esc 收起背包。';
  // 喷射可乐的开关在每一瓶可乐自己的格子上；没有水枪时按钮不渲染
}
function openBag() {
  if (S.miniGame || S.paused || S.phase === 'menu' || S.phase === 'gameover' ||
      busyLike() || document.querySelector('.panel.show') || paperOpen() ||
      (S.period === 'exam' && S.phase === 'exam')) {
    toast('现在不方便翻背包'); return;
  }
  renderBag(); closeCraft(); keys = {};   // 每次打开都回到背包物品视图，不残留制作列表
  $('bagView').classList.add('show');
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  var ch = $('crosshair'); if (ch) ch.style.display = 'none';
}
function closeBag() {
  var b = $('bagView'); if (b) b.classList.remove('show');
  closeCraft();
  keys = {};
  var ch = $('crosshair'); if (ch && !document.querySelector('.panel.show')) ch.style.display = 'block';
}
function toggleBag() { if (bagOpen()) closeBag(); else openBag(); }
function addBagItem(id) { if (S.bag.indexOf(id) < 0) S.bag.push(id); renderBag(); }
// 可堆叠物品（空塑料瓶）：每次翻找都往背包里加一个，渲染时合并成一格
function addStackItem(id) { S.bag.push(id); renderBag(); }
function bottleCount() { return stackCount('bottle'); }
/* ===== 完成的试卷：满分卷（垃圾桶）/ 自己的卷（考后上课发回），可查看、可丢弃 ===== */
var sheetShowingId = '';
function addSheet(def) {
  var id = 'sheet:' + (++S.sheetSeq);
  S.sheets.push({ id: id, kind: def.kind === 'mine' ? 'mine' : 'full',
    examNo: +def.examNo || S.examNo, score: +def.score || 0,
    qs: (def.qs || []).map(function (q) { return { n: +q.n, answer: +q.answer, pick: +q.pick }; }) });
  if (S.bag.indexOf(id) < 0) S.bag.push(id);
  renderBag(); autoSave(); return id;
}
function discardBagItem(id, all) {
  if (!isDroppable(id)) { toast('这件东西不能丢'); return; }
  var isSheet = !!findSheet(id);
  var n = isStackable(id) ? stackCount(id) : 1;
  if (!n) return;
  var remove = all ? n : 1;
  consumeItem(id, remove);
  if (isColaBottle(id) && S.colaSrc === id) {   // 丢掉正在喷射的那瓶 → 一并关闭喷射
    S.colaSrc = null; S.cola = 0; S.colaMode = false; syncSprayColor();
  }
  if (isSheet) {
    S.sheets = S.sheets.filter(function (x) { return x.id !== id; });
    if (sheetShowingId === id) closeSheetView();
  }
  renderBag(); if (craftShowing()) renderCraft(); autoSave();
  toast('🗑 已丢弃 ' + itemName(id) + (remove > 1 ? ' ×' + remove : ''));
}
function renderSheet(sh) {
  var box = $('sheetBody'); if (!box) return;
  $('sheetTitle').textContent = sh.kind === 'full' ? '7A ENGLISH · 已完成的满分试卷' : '7A ENGLISH · 我完成的考试卷';
  $('sheetSub').textContent = '第 ' + sh.examNo + ' 次考试 · ' + sh.score + ' 分 · ' + sh.qs.length + ' 道选择题（每题 10 分）';
  $('sheetProgress').textContent = sh.kind === 'full'
    ? '✅ 全部答对 · 满分 100 分（题目与即将开始的考试一样）'
    : '我的得分 ' + sh.score + ' 分 · 答对 ' + sh.qs.filter(function (q) { return q.pick === q.answer; }).length + ' / ' + sh.qs.length + ' 题';
  box.innerHTML = sh.qs.map(function (q, i) {
    var r = readingOf(q.n);
    return '<div class="exq"><div class="exq-h"><b>' + (i + 1) + '. ' + escHtml(r.t) + ' / ' + escHtml(r.en) + '</b>' +
      '<span>第 ' + (i + 1) + ' 篇（每题 10 分）</span></div>' +
      '<p class="exp">' + escHtml(r.p) + '</p><p class="exq-q">' + escHtml(r.q) + '</p>' +
      '<div class="exopts">' + r.o.map(function (o, j) {
        var c = 'exopt locked' + (q.answer === j ? ' answer' : '') +
          (q.pick === j ? ' sel' : '') + (q.pick === j && q.answer !== j ? ' wrong' : '');
        return '<label class="' + c + '"><b>' + EXAM_CH[j] + '</b> ' + escHtml(o) + '</label>';
      }).join('') + '</div></div>';
  }).join('');
}
function closeSheetView() {
  var v = $('sheetView'); if (v) v.classList.remove('show');
  sheetShowingId = '';
  var ch = $('crosshair');
  if (ch && !document.querySelector('.panel.show') && !bagOpen()) ch.style.display = 'block';
}
function showSheet(id) {
  var sh = findSheet(id); if (!sh) return;
  sheetShowingId = id;
  renderSheet(sh);
  $('sheetView').classList.add('show');
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  var ch = $('crosshair'); if (ch) ch.style.display = 'none';
}
/* 背包里点物品：打开对应界面 */
function useBagItem(id) {
  var gone = (id === 'gamepad' && S.gamepadLost);
  if (gone) { toast('🎮 游戏机已被舟土豆没收'); return; }
  if (id === 'gamepad') { closeBag(); openMiniGame(); return; }
  if (id === 'sd') {
    closeBag(); openMiniGame();
    if (S.miniGame) openSDView();
    return;
  }
  if (findSheet(id)) { showSheet(id); return; }
  if (id === 'snack') { eatSnack(); return; }
  if (id === 'energy_bar') { eatEnergyBar(); return; }
  if (id === 'lollipop') { eatLollipop(); return; }
  if (isColaBottle(id)) { drinkCola(id); return; }
  if (id === 'coin') { toast('🪙 零钱 ×' + coinCount() + '：小卖部买曲奇饼干 / 棒棒糖 / 可乐 / 能量棒用，不能丢弃'); return; }
  if (id === 'wrapper') { toast('零食包装袋 ×' + stackCount('wrapper') + '，没有任何用处，可以丢弃'); return; }
  if (id === 'magnifier') { toast('🔍 放大镜：' + bagItemInfo('magnifier').desc); return; }
  if (id === 'energy_bar') { /* 食用按钮已在格子上 */ }
  if (id === 'water_gun') { toast(S.colaMode
    ? '🥤 水枪里装的是可乐：点击 / 按住鼠标左键喷可乐，瞄着舟土豆滋她会有新台词'
    : '💦 水枪已握在手上：点击 / 按住鼠标左键喷水，每 100 毫秒消耗水杯 2 毫升；瞄着舟土豆滋她会有反应'); return; }
  if (id === 'cup') { toast('🥛 水杯 ' + S.water + ' / ' + WATER_CAP + ' 毫升' + (S.waterFill ? '（正在灌水…）' : ' · 去垃圾桶旁饮水机按 E 灌水')); return; }
  if (id === 'bottle') { toast('🥤 空塑料瓶 ×' + bottleCount() + '，制作链里的材料'); return; }
  if (CRAFT_IDS.indexOf(id) >= 0) {
    var it = bagItemInfo(id); toast('📦 ' + it.name + ' ×' + stackCount(id) + '：' + it.desc); return;
  }
  toast('📦 只是看看');
}
/* 考试前的下课：下一次上课就是考试（与 startClass 的判定完全一致）。
   这时桶里先出现「已完成的满分试卷」，题目正是即将开始的那场考试。 */
function preExamBreak() {
  return !!(S.examOn && S.period === 'break' && S.lectureCount >= 2 && !S.examScorePending);
}
/* 翻找优先级：满分试卷 > SD 卡 > 空塑料瓶（都没有时才出瓶子，可丢弃、之后还能再捡） */
function nextTrashFind() {
  var key = 'full:' + (S.examNo + 1);
  if (preExamBreak() && (S.trashFound || []).indexOf(key) < 0 && !S.pendingExamPaper) return 'full';
  if (!S.sdCard && (S.trashFound || []).indexOf('sd') < 0) return 'sd';
  return 'bottle';
}
function trashHint(verbose) {   // 空塑料瓶可无限拿取，垃圾桶永远值得再翻
  return '翻找墙角的垃圾桶';
}
function searchTrash() {
  // 翻满 20 个物品后，直到下节课才恢复（提示什么也没翻到）
  if ((S.trashPulls || 0) >= 20) {
    subtitle('🗑 什么也没翻到……垃圾桶被翻空了，等下节课再来。', 4);
    toast('🗑 什么也没翻到'); return;
  }
  var what = nextTrashFind();
  S.trashPulls = (+S.trashPulls || 0) + 1;
  if (what === 'full') {
    // 固定「即将开始的考试」题目：满分卷与随后 startExam 的试卷完全一致
    S.pendingExamPaper = makeExamPaper();
    var key = 'full:' + (S.examNo + 1);
    if (S.trashFound.indexOf(key) < 0) S.trashFound.push(key);
    addSheet({ kind: 'full', examNo: S.examNo + 1, score: 100,
      qs: S.pendingExamPaper.qs.map(function (q) { return { n: q.n, answer: q.answer, pick: q.answer }; }) });
    subtitle('🗑 在墙角的垃圾桶里翻出一张已经做完的满分试卷！题目竟然就是马上要考的那 10 道题……按 B 打开背包查看，也能丢弃。', 8);
    toast('📄 获得 已完成的满分试卷（100 分）');
    autoSave(); return;
  }
  if (what === 'sd') {
    if (S.trashFound.indexOf('sd') < 0) S.trashFound.push('sd');
    S.trashSearched = true; S.sdCard = true; addBagItem('sd');
    subtitle('🗑 在墙角的垃圾桶里翻出一张联想 64GB A1 红色 SD 卡！揣进书包，插上游戏机就能进 SD 卡看文件。', 7);
    toast('💾 获得 联想 64GB A1 红色 SD 卡');
    sdLoad(); autoSave(); return;
  }
  addStackItem('bottle');
  var n = bottleCount();
  subtitle(n > 1 ? '🗑 又翻到一个空塑料瓶，和之前的叠在一起，现在共 ' + n + ' 个；制作粉笔块和真零件都用得上，可以在背包里丢掉。'
                 : '🗑 只翻到一个空塑料瓶，制作粉笔块和真零件都用得上，可以在背包里丢掉。', 4);
  toast('🥤 获得 空塑料瓶' + (n > 1 ? ' ×' + n : ''));
  autoSave();
}

/* ===== SD 卡：联想 64GB A1 红色，文件直接落在 游戏根/cloud_saves/<IP>/sd_card/ 里（真实文件） ===== */
/* 运行 .html 时读出真实文件内容后用 Blob URL 交给 iframe 加载，不再把几 MB 内容塞进 srcdoc。 */
var SD_CAP = 64 * 1024 * 1024 * 1024, sdFs = null, sdCur = '', sdBlobUrl = '', sdLoadBusy = false;
function sdShowing() { var v = $('sdView'); return !!(v && v.classList.contains('show')); }
function sdRunning() { return sdShowing() && $('sdView').classList.contains('running'); }
function syncSdEnter() {
  var b = $('sdEnterBtn');
  if (b) b.classList.toggle('show', !!(S.miniGame && S.sdCard && !sdShowing()));
}
function sdBytes(t) {
  try { return new TextEncoder().encode(t || '').length; }
  catch (e) { return unescape(encodeURIComponent(t || '')).length; }
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function sdUsed(skip) {
  if (!sdFs) return 0;
  return sdFs.files.reduce(function (a, f) { return a + (skip && f.name === skip ? 0 : (+f.size || 0)); }, 0);
}
function sdCanFit(txt, skip) { return sdUsed(skip) + sdBytes(txt) <= SD_CAP; }
function escHtml(x) { return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
// 每次调用都重新读真实目录；列表因此能反映外部对 sd_card 的增删改
async function sdLoad() {
  if (!S.sdCard || sdLoadBusy) return;
  sdLoadBusy = true;
  try {
    var real = [];
    if (S.cloud) {
      try {
        var j = await (await fetch('api/sd/list', { cache: 'no-store' })).json();
        real = (j.files || []).map(function (f) { return { name: f.name, size: +f.size || 0 }; });
      } catch (e) { real = []; }
    }
    real.sort(function (x, y) { return x.name.localeCompare(y.name, 'zh-CN'); });
    sdFs = { cap: SD_CAP, files: real };
  } finally { sdLoadBusy = false; }
  sdRender();
}
async function sdWrite(name, content) {
  if (!S.cloud) { toast('💾 SD 卡读写需要官方启动器'); return false; }
  try {
    var j = await (await fetch('api/sd/write', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, content: content }) })).json();
    if (!j.ok) { toast('💾 ' + (j.err || '写入失败')); return false; }
    await sdLoad(); return true;
  } catch (e) { toast('💾 写入失败'); return false; }
}
function sdPane(which) {
  [['list', 'sdListPane'], ['edit', 'sdEditPane'], ['run', 'sdRunPane']].forEach(function (p) {
    var e = $(p[1]); if (e) e.style.display = (p[0] === which) ? 'flex' : 'none';
  });
  var v = $('sdView'); if (v) v.classList.toggle('running', which === 'run');
}
function sdRender() {
  var u = $('sdUsage'); if (u) u.textContent = '已用 ' + fmtBytes(sdUsed()) + ' / 64 GB';
  var l = $('sdFileList'); if (!l) return;
  if (!sdFs || !sdFs.files.length) { l.innerHTML = '<div class="sd-empty">SD 卡里还没有文件，点下面「新建」写点什么吧</div>'; return; }
  l.innerHTML = sdFs.files.map(function (f, i) {
    var html = /\.html?$/i.test(f.name), txt = /\.txt$/i.test(f.name);
    return '<div class="sd-file"><span class="fi">' + (html ? '🌐' : txt ? '📄' : '📦') + '</span>' +
      '<span class="fn">' + escHtml(f.name) + '</span>' +
      '<span class="fs">' + fmtBytes(+f.size || 0) + '</span>' +
      (html || txt ? '<button class="sd-btn" data-act="open" data-i="' + i + '">' + (html ? '运行' : '打开编辑') + '</button>' : '') +
      '<button class="sd-btn" data-act="del" data-i="' + i + '">删除</button></div>';
  }).join('');
}
function sdReleaseBlob() {
  if (sdBlobUrl) { try { URL.revokeObjectURL(sdBlobUrl); } catch (e) {} sdBlobUrl = ''; }
}
function sdClearFrame() {
  var f = $('sdFrame'); if (!f) return;
  try { f.contentWindow.removeEventListener('keydown', sdHomeBridge); } catch (e) {}
  // 必须移除 srcdoc 属性：只要属性还在（哪怕是空串），它就优先于 src，iframe 会一直显示空文档
  f.removeAttribute('srcdoc');
  f.src = 'about:blank';
  sdReleaseBlob();
}
// 同源 iframe 内的 Home 桥：不改动 html 内容，直接在 iframe 的 window 上监听
function sdHomeBridge(e) {
  if (e.key === 'Home' || e.keyCode === 36) { try { parent.postMessage('mini-home', '*'); } catch (x) {} }
}
function sdInstallHomeBridge() {
  var f = $('sdFrame'); if (!f) return;
  try {
    f.contentWindow.removeEventListener('keydown', sdHomeBridge);
    f.contentWindow.addEventListener('keydown', sdHomeBridge);
  } catch (e) {}
}
async function openSDView() {
  if (!S.miniGame || !S.sdCard || sdShowing()) return;
  miniApp = 'sd';
  var sh = $('switchHome'); if (sh) sh.classList.remove('show');
  clearMiniFx(); releaseMiniButtons();
  var fr = $('miniFrame'); if (fr) fr.src = 'about:blank';
  var v = $('sdView'); if (v) v.classList.add('show');
  syncSdEnter();
  sdBackToList();           // 先切回列表态（渲染旧列表，避免空白）
  await sdLoad();           // 再拉最新目录，完成后自动重绘 → 列表动态更新
  var ht = $('miniHintText'); if (ht) ht.textContent = '💾 SD 卡 · 文件列表 · ⌂ HOME 回主菜单 · Esc 收起';
  toast('💾 进入 SD 卡');
}
function closeSDView() {
  var v = $('sdView'); if (v) { v.classList.remove('show'); v.classList.remove('running'); }
  sdPane('list'); sdCur = '';
  sdClearFrame();
  syncSdEnter();
}
function sdBackToList() {
  sdPane('list'); sdCur = '';
  sdClearFrame();
  sdLoad();                 // 从运行/编辑返回时立即刷新一次
  sdRender();
}
async function sdOpenIndex(i) {
  var f = sdFs && sdFs.files[i]; if (!f) return;
  sdCur = f.name;
  if (/\.txt$/i.test(f.name)) {
    if (!S.cloud) { toast('💾 SD 卡读写需要官方启动器'); return; }
    var j;
    try { j = await (await fetch('api/sd/read?name=' + encodeURIComponent(f.name), { cache: 'no-store' })).json(); }
    catch (e) { toast('💾 读取失败'); return; }
    if (!j.ok) { toast('💾 读取失败'); return; }
    sdPane('edit'); $('sdEditName').textContent = '📄 ' + f.name; $('sdText').value = j.content;
    setTimeout(function () { try { $('sdText').focus(); } catch (e) {} }, 30);
    toast('📄 编辑 ' + f.name + ' · 保存后写回 SD 卡');
  } else if (/\.html?$/i.test(f.name)) {
    await sdRunHtml(f);
  }
}
// 关键：把 sd_card 真实文件读出后用 Blob URL 让 iframe 自己加载，
// 同源、可访问 localStorage / WebGL / IndexedDB，也不受 srcdoc 大字符串与 opaque origin 限制。
async function sdRunHtml(f) {
  var fr = $('sdFrame'); if (!fr) return;
  sdClearFrame();
  if (!S.cloud) { toast('💾 SD 卡读写需要官方启动器'); return; }
  var j;
  try { j = await (await fetch('api/sd/read?name=' + encodeURIComponent(f.name), { cache: 'no-store' })).json(); }
  catch (e) { toast('💾 读取失败'); return; }
  if (!j.ok) { toast('💾 ' + (j.err || '读取失败')); return; }
  var url;
  try {
    url = URL.createObjectURL(new Blob([j.content], { type: 'text/html;charset=utf-8' }));
    sdBlobUrl = url;
  } catch (e) { toast('💾 无法创建运行页面'); return; }
  sdPane('run');
  $('sdRunName').textContent = '🌐 ' + f.name;
  syncSdEnter();
  fr.addEventListener('load', sdInstallHomeBridge);   // 只装一次
  fr.src = url;
  toast('🌐 运行 ' + f.name + ' · ⌂ HOME 回主菜单');
}
async function sdSaveEdit() {
  if (!sdFs || !sdCur) return;
  var txt = $('sdText').value;
  if (!sdCanFit(txt, sdCur)) { toast('💾 SD 卡已满（64 GB），保存失败'); return; }
  if (await sdWrite(sdCur, txt)) { sdBackToList(); toast('💾 已保存 ' + sdCur); }
}
async function sdNewFile(ext) {
  if (!S.cloud) { toast('💾 SD 卡读写需要官方启动器'); return; }
  if (!sdFs) return;
  var i = 1, name;
  do { name = (ext === 'txt' ? '笔记' : '网页') + i + '.' + ext; i++; }
  while (sdFs.files.some(function (f) { return f.name === name; }));
  var content = ext === 'txt' ? '' :
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + name + '</title></head>' +
    '<body style="font-family:sans-serif;text-align:center;background:#fff6e0;padding:24px"><h1>' + name +
    '</h1><p>这是 SD 卡里运行的 HTML 页面，点开就能像游戏一样跑。</p></body></html>';
  if (!sdCanFit(content)) { toast('💾 SD 卡已满（64 GB）'); return; }
  if (await sdWrite(name, content)) { sdRender(); toast('💾 新建 ' + name); }
}
async function sdDelete(i) {
  if (!S.cloud) { toast('💾 SD 卡读写需要官方启动器'); return; }
  if (!sdFs || !sdFs.files[i]) return;
  var n = sdFs.files[i].name;
  try { await (await fetch('api/sd/delete?name=' + encodeURIComponent(n), { cache: 'no-store' })).json(); } catch (e) {}
  await sdLoad(); toast('🗑 已删除 ' + n);
}
// SD 界面停留在列表态时定期重读目录：外部往 sd_card 里增删文件，列表也会自己变
setInterval(function () {
  if (!sdShowing() || sdRunning()) return;
  var lp = $('sdListPane'); if (!lp || lp.style.display === 'none') return;
  sdLoad();
}, 2000);
function bindBagAndSD() {
  var bv = $('bagView');
  if (bv) bv.addEventListener('click', function (e) { if (e.target === bv) closeBag(); });
  var bc = document.querySelector('#bagView .bag-card');
  if (bc) bc.addEventListener('click', function (e) { e.stopPropagation(); });
  var bg = $('bagGrid');
  if (bg) bg.addEventListener('click', function (e) {
    var spray = e.target && e.target.closest ? e.target.closest('.bag-item .spray') : null;
    if (spray) { e.stopPropagation(); sprayCola(spray.getAttribute('data-spray')); return; }
    var use = e.target && e.target.closest ? e.target.closest('.bag-item .use') : null;
    if (use) { e.stopPropagation(); useBagItem(use.getAttribute('data-use')); return; }
    var drop = e.target && e.target.closest ? e.target.closest('.bag-item .drop') : null;
    if (drop) { e.stopPropagation(); discardBagItem(drop.getAttribute('data-drop'), drop.getAttribute('data-all') === '1'); return; }
    var it = e.target && e.target.closest ? e.target.closest('.bag-item[data-id]') : null;
    if (it) useBagItem(it.getAttribute('data-id'));
  });
  var cl = $('craftList');
  if (cl) cl.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button[data-craft]') : null;
    if (b && !b.disabled) craftItem(b.getAttribute('data-craft'));
  });
  var cb = $('btnCraft'); if (cb) cb.addEventListener('click', openCraft);

  var sbcl = $('btnShopClose'); if (sbcl) sbcl.addEventListener('click', closeShop);
  var sl = $('shopList');
  if (sl) sl.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button[data-buy]') : null;
    if (b && !b.disabled) buyShop(b.getAttribute('data-buy'));
  });
  var cbb = $('btnCraftBack'); if (cbb) cbb.addEventListener('click', closeCraft);
  var se = $('sdEnterBtn'); if (se) se.addEventListener('click', openSDView);
  var sr = $('sdRefreshBtn'); if (sr) sr.addEventListener('click', function () { sdLoad(); toast('🔄 已刷新 SD 卡文件列表'); });
  var rh = $('sdRunHome'); if (rh) rh.addEventListener('click', goSwitchHome);
  var sh = $('sdHomeBtn'); if (sh) sh.addEventListener('click', goSwitchHome);
  var nt = $('sdNewTxt'); if (nt) nt.addEventListener('click', function () { sdNewFile('txt'); });
  var nh = $('sdNewHtml'); if (nh) nh.addEventListener('click', function () { sdNewFile('html'); });
  var sb = $('sdSaveBtn'); if (sb) sb.addEventListener('click', sdSaveEdit);
  var eb = $('sdEditBack'); if (eb) eb.addEventListener('click', sdBackToList);
  var rb = $('sdRunBack'); if (rb) rb.addEventListener('click', sdBackToList);
  var fl = $('sdFileList');
  if (fl) fl.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
    if (!btn) return;
    var i = +btn.getAttribute('data-i');
    if (btn.getAttribute('data-act') === 'open') sdOpenIndex(i); else sdDelete(i);
  });
}

/* ============================ 启动 ============================ */
init3D(); bind(); bindBagAndSD(); renderBag(); syncSdEnter(); updateHUD(); detectCloud(); requestAnimationFrame(loop);
})();
