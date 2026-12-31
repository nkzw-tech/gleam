#!/bin/bash
set -eu
tests=$(cd "$(dirname "$0")" && pwd)
cd "$tests/../../mobile"
export GLEAM_TOKEN="$(printf 'test%.0s' {1..12})"
export GLEAM_HOME="$(mktemp -d /tmp/gleam-ui.XXXXXX)"
echo "$GLEAM_HOME"
export GLEAM_STREAM_THREAD=66666666-6666-4666-8666-666666666666
export GLEAM_REFERENCE_THREAD=99999999-9999-4999-8999-999999999999
export GLEAM_RESUME_THREAD=44444444-4444-4444-8444-444444444444
export GLEAM_WIDGET_THREAD=dddddddd-dddd-4ddd-8ddd-dddddddddddd
export GLEAM_REVIEW_THREAD=55555555-5555-4555-8555-555555555555
export GLEAM_REMOTE=''
export CODEX_THREAD_ID=11111111-1111-4111-8111-111111111111
mkdir -p "$GLEAM_HOME/forecast/sheets"
if [[ -n "${GLEAM_TEST_SHEET:-}" ]]; then
  cp "$GLEAM_TEST_SHEET" "$GLEAM_HOME/forecast/sheets/snow.js"
else
  cat > "$GLEAM_HOME/forecast/sheets/snow.js" <<'JS'
let settings;
function frame(done) {
  const children = [
    {id:1,kind:'segments',props:{title:'Minimum depth',options:['5 cm','10 cm','20 cm'],value:settings.depth},children:[]},
    {id:2,kind:'button',props:{title:'Apply settings'},children:[]}
  ];
  return JSON.stringify({tree:{id:0,kind:'root',props:{},children},storage:'{}',sheetResult:done?JSON.stringify(settings):undefined});
}
globalThis.Gleam={
  mount(raw){settings=JSON.parse(raw);return frame(false)},
  dispatch(id,event,value){if(id===1)settings.depth=value;return frame(id===2)}
};
JS
fi
echo '{"header":"cover","widgets":{"lifts":{"title":"Ski runs","type":"list","controls":[{"kind":"counter","key":"runs","value":0,"label":"Runs"}]}}}' > "$GLEAM_HOME/forecast/gleam.json"
if [[ -n "${GLEAM_TEST_WIDGET:-}" ]]; then
  cp "$GLEAM_TEST_WIDGET" "$GLEAM_HOME/forecast/widget.json"
else
  echo '{"type":"custom","title":"Snow","route":"#/forecast","views":{"small":{"id":1,"kind":"widget","props":{},"children":[{"id":2,"kind":"text","props":{"title":"24 cm"},"children":[]}]}}}' > "$GLEAM_HOME/forecast/widget.json"
fi
cat > "$GLEAM_HOME/forecast/index.html" <<'HTML'
<meta charset="utf-8"><meta name="viewport" content="width=device-width,viewport-fit=cover">
<body style="margin:0;min-height:210vh;font:18px system-ui;color-scheme:light dark">
<header style="height:250px;position:relative;overflow:hidden;color:white">
  <svg style="position:absolute;width:100%;height:100%"><rect width="100%" height="100%" fill="#4455ac"/></svg>
  <div style="position:absolute;bottom:16px;left:16px"><h1>Happo-one</h1></div>
</header>
<p>Hakuba · 1,831 m</p>
<button id="select">Choose resort</button>
<button id="sheet">Snow details</button>
<button id="native">Snow settings</button>
<p id="result"></p>
<p id="destination"></p>
<script>
const result = document.querySelector('#result');
window.addEventListener('hashchange', () => {
  if (location.hash === '#/forecast') document.querySelector('#destination').textContent = 'Widget forecast';
});
if (location.hash === '#/snow') {
  document.body.innerHTML = '<button onclick="gleam.close(\'Done\')">Close snow details</button>';
} else {
  document.querySelector('#select').onclick = async () => result.textContent = await gleam.select({
    title: 'Choose a resort', selected: 'Happo-one', options: ['Happo-one', 'Hakuba 47', 'Tsugaike', 'Cortina']
  });
  document.querySelector('#native').onclick = async () => {
    const saved = await gleam.sheet({title:'Snow settings',native:'snow',props:{depth:'10 cm',alerts:true}});
    result.textContent = saved ? 'Minimum ' + saved.depth + (saved.alerts ? ' enabled' : '') : 'Cancelled';
  };
  document.querySelector('#sheet').onclick = async () => result.textContent = await gleam.sheet({title:'Snow details', route:'#/snow'});
  window.addEventListener('gleam:active', async () => {
    try {
      await gleam.widget('snow', {type:'metric', title:'Happo-one', value:'24 cm', detail:'Overnight snow'});
      await gleam.widget('forecast', await (await fetch('./widget.json')).json());
      const taps = await gleam.widgetChanges('lifts');
      if (taps.length) {
        const runs = taps.reduce((sum, tap) => sum + tap.value, 0);
        await gleam.widget('lifts', {title:'Ski runs', type:'list', controls:[{key:'runs',kind:'counter',label:'Runs',value:runs}]}, taps.map(tap => tap.id));
        result.textContent = 'Completed runs ' + runs;
      } else { result.textContent = 'Updated snowfall'; }
    } catch (error) { result.textContent = String(error); }
  });
}
</script>
</body>
HTML
cat > "$GLEAM_HOME/packing.js" <<'JS'
let items=[{id:2,name:"Helmet",checked:false}];
function frame() {
  return JSON.stringify({tree:{id:0,kind:'root',props:{},children:[
    {id:1,kind:'label',props:{title:'Hakuba'},children:[]},
    ...items.map(({id,name,checked})=>({id,kind:'check',props:{title:name,checked},children:[]}))
  ]},storage:JSON.stringify({items})});
}
globalThis.Gleam={mount(raw){items=JSON.parse(raw).items||items;return frame()},dispatch(){items[0].checked=!items[0].checked;return frame();}};
JS
cat > "$GLEAM_HOME/review.html" <<'HTML'
<meta name="nkzw-mockup-server" content="local"><meta name="viewport" content="width=device-width">
<label><input type="checkbox" role="switch" aria-label="Choose layout" switch>Choose layout</label>
<script>
document.querySelector('input').onchange=async()=>{
  const path='/_nkzw/decisions';
  const version=(await fetch(path)).headers.get('etag');
  await fetch(path,{method:'PUT',headers:{'If-Match':version},body:JSON.stringify({
    schema:1,review:'fixture',decisions:[{title:'Layout',label:'Inline',status:'chosen',note:'',comments:[]}],
    records:{'layout/v1':{choice:'inline'}}
  })});
};
</script>
HTML
node cli.mjs publish --local "$GLEAM_HOME/review.html" --id review-test --kind mockup --title Gleam --subtitle 'Design review' >/dev/null
node cli.mjs publish --local "$GLEAM_HOME/packing.js" --id packing --kind native --title Packing --icon backpack.fill >/dev/null
mkdir -p "$GLEAM_HOME/clock"
cat > "$GLEAM_HOME/clock/index.html" <<'HTML'
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="margin:0;min-height:210vh;text-align:center">
<header>
  <svg style="width:100%;height:160px"><circle cx="50%" cy="50%" r="60" fill="orange"/></svg>
  <h1>How old are you?</h1>
</header>
</body>
HTML
node cli.mjs publish --local "$GLEAM_HOME/clock" --id clock --title Clock --kind web --icon clock >/dev/null
node cli.mjs publish --local "$GLEAM_HOME/forecast" --id happo --title Happo-one --kind web --subtitle 'Snow forecast' --pinned --icon mountain.2.fill >/dev/null
node --input-type=module <<'JS'
import {Registry} from './registry.mjs';
import {ChatSession} from './chat.mjs';
import {sealDirectory} from './messages.mjs';
const db=new Registry(), review=db.item('review-test')
const projectID=process.env.GLEAM_TEST_PROJECT || '22222222-2222-4222-8222-222222222222'
const updated=Math.floor(Date.now()/1000)
const efforts=['low','medium','high','xhigh','max','ultra','persistent']
const directory = {
  models:[
    {id:'gpt-6.3-astra',name:'GPT-6.3 Astra',fast:true,defaultEffort:'medium',efforts,isDefault:true},
    {id:'gpt-6.2-sol',name:'GPT-6.2 Sol',fast:true,defaultEffort:'medium',efforts:efforts.slice(0,6),isDefault:false},
    {id:'gpt-6.1-sol',name:'GPT-6.1 Sol',fast:true,defaultEffort:'medium',efforts,isDefault:false},
    {id:'gpt-6.1-terra',name:'GPT-6.1 Terra',defaultEffort:'medium',efforts:efforts.slice(0,5),isDefault:false},
    ...['Fable','Opus','Sonnet','Haiku'].map(name=>({id:'claude:'+name.toLowerCase(),name:'Claude '+name,
      defaultEffort:name==='Haiku'?'':'high',efforts:efforts.slice(0,name==='Haiku'?0:name==='Sonnet'?3:5),isDefault:name==='Opus'}))
  ],
  projects:[{id:projectID,name:'Snow lab'},{id:'maps',name:'Trail maps'},{id:'77777777-7777-4777-8777-777777777777',name:'Journal'}],
  apps:{packing:process.env.CODEX_THREAD_ID},
  origins:{['review-test:'+review.revision]:process.env.CODEX_THREAD_ID},
  threads:[
    {id:process.env.CODEX_THREAD_ID,title:'Ski conditions',model:'gpt-6.3-astra',effort:'high',project:'Snow lab',projectID,updated},
    {id:process.env.GLEAM_TEST_THREAD || '33333333-3333-4333-8333-333333333333',title:'Trip planning',project:'Snow lab',projectID,updated},
    {id:process.env.GLEAM_REFERENCE_THREAD,title:'Icon review',project:'Snow lab',projectID,updated},
    ...['Offline regions','Contour labels','Summit markers','Widget ideas','Route sharing','Elevation profile'].map((title,i)=>({id:i===0 ? process.env.GLEAM_RESUME_THREAD : i===3 ? process.env.GLEAM_WIDGET_THREAD : i===5 ? process.env.GLEAM_REVIEW_THREAD : crypto.randomUUID(),title,project:'Trail maps',projectID:'maps',updated,active:i===1||i===2,waiting:i===2,unread:i===0||i===2})),
    {id:'88888888-8888-4888-8888-888888888888',title:'Import field notes',blocker:'Please grant access to the notes folder.',unread:true,project:'Journal',projectID:'77777777-7777-4777-8777-777777777777',updated},
    {id:process.env.GLEAM_STREAM_THREAD,title:'Packing list',project:'',updated}
  ]
};
const gallery = directory.threads.find(t => t.id === process.env.GLEAM_REVIEW_THREAD);
gallery.unread = true;
new ChatSession(Buffer.alloc(32,7)).shareReviews(directory.threads, [{
  id: gallery.id, mockups: [{label: 'Compare routes', revision: 'v1', path: process.env.GLEAM_HOME + '/Library/Application Support/Gleam/reviews/gallery.html'}]
}]);
import {writeFileSync} from 'node:fs';
writeFileSync(process.env.GLEAM_HOME + '/fixture.json', JSON.stringify(directory));
db.directory(sealDirectory(directory,Buffer.alloc(32,7)));
JS
export GLEAM_PORT=5914
unset GLEAM_TOKEN_FILE
mkdir -p "$GLEAM_HOME/Library/Application Support/Gleam/reviews"
echo '<button onclick="this.textContent=42">Calculate</button>' > "$GLEAM_HOME/Library/Application Support/Gleam/reviews/test.html"
reviews="$GLEAM_HOME/Library/Application Support/Gleam/reviews"
cat > "$reviews/packing.widget.json" <<'JSON'
{"schema":1,"icon":"backpack.fill","accent":"orange","tile":{"type":"list","title":"Ski weekend","controls":[{"key":"goggles","label":"Goggles","kind":"check","value":0},{"key":"gloves","label":"Gloves","kind":"check","value":1},{"key":"socks","label":"Socks","kind":"counter","value":2}]}}
JSON
cat > "$reviews/hakuba.widget.json" <<'JSON'
{"schema":1,"icon":"mountain.2.fill","accent":"blue","tile":{"type":"forecast","title":"Hakuba","value":"24 cm","detail":"Overnight snow","labels":["Fri","Sat","Sun","Mon","Tue","Wed"],"values":[24,38,12,4,0,6]}}
JSON
cat > "$reviews/github.widget.json" <<'JSON'
{"schema":1,"icon":"arrow.triangle.pull","accent":"green","tile":{"type":"metric","title":"GitHub","value":"No activity"},"schedule":[{"at":"2020-01-01T00:00:00Z","tile":{"type":"chart","title":"GitHub","value":"8 merged","detail":"Pull requests this week","values":[1,1,4,4,6,7,8]}},{"at":"2099-01-01T00:00:00Z","tile":{"type":"metric","title":"GitHub","value":"New week"}}]}
JSON
cp "$tests/../Gleam/Assets.xcassets/AppIcon.appiconset/Gleam.png" "$reviews/inbox.png"
cp "$reviews/inbox.png" "$reviews/app.png"
if [[ -n "${GLEAM_TEST_MOVIE:-}" ]]; then cp "$GLEAM_TEST_MOVIE" "$reviews/route.mp4"; fi
# Split a multi-byte character across the first preview chunk.
node -e 'process.stdout.write("<!--" + "雪".repeat(800000) + "-->")' > "$reviews/gallery.html"
# Apollo initializes its Markdown renderer before mounting any controls.
cat > "$reviews/routes.html" <<'HTML'
<meta name="nkzw-mockup-server" content="local"><body><script>
new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]));
const button = document.createElement('button');
button.textContent = 'Error';
button.ariaPressed = 'false';
button.onclick = () => {
  localStorage.setItem('choice', 'true');
  button.ariaPressed = localStorage.getItem('choice');
};
document.body.append(button);
const endpoint = '/_nkzw/decisions';
fetch(endpoint).then(async response => {
  const saved = await response.json();
  const pick = document.createElement('button');
  pick.textContent = saved ? 'Selected river' : 'Choose river';
  pick.onclick = async () => {
    const choice = {title:'Route',label:'River',letter:'B',status:'chosen',note:'Avoid traffic'};
    const result = await fetch(endpoint, {method:'PUT',headers:{'If-Match':response.headers.get('etag')},
      body:JSON.stringify({schema:1,review:'Routes',decisions:[choice],records:{}})});
    if (result.ok) pick.textContent = 'Selected river';
  };
  document.body.append(pick);
});
</script></body>
HTML
cat "$reviews/routes.html" >> "$reviews/gallery.html"
HOME="$GLEAM_HOME" node "$tests/chat.mjs" &
chat=$!
trap 'kill "$chat" 2>/dev/null || true' EXIT
node server.mjs
