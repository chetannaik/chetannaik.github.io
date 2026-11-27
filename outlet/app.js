/* Outlet GPS: live location store finder for Seattle Premium Outlets.
   Your location never leaves the phone. The page only downloads map tiles
   (OpenStreetMap) and store positions (OpenStreetMap via Overpass). */
(function(){
"use strict";
var CENTER=[48.0934,-122.1876];           // approximate; replaced by the mall outline from map data
var KEY="outlet-gps-v1", OSMKEY="outlet-gps-osm-v1", OSM_TTL=7*864e5;
var WALK=75, DETOUR=1.25;                 // metres per minute, path vs straight line
var OVERPASS=["https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter"];

function $(id){return document.getElementById(id);}
function mk(tag,cls,txt){var e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e;}
function load(k,d){try{var v=JSON.parse(localStorage.getItem(k));return v==null?d:v;}catch(e){return d;}}
function save(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}

/* ---------- stores ---------- */
var stores=(window.OUTLET_STORES||[]).map(function(r,i){
  return {id:i,name:r[0],suite:r[1],zone:r[2],tags:r[3]||"",deal:r[4]||"",kind:r[5]||"",note:r[6]||"",list:!!r[7],lat:null,lon:null,approx:false};
});
var state=load(KEY,{visited:{},chip:"list"});
if(!state.visited)state.visited={};
var me=null, heading=null, selected=null, query="";

/* ---------- name matching ---------- */
var ALIAS={"jcrew":"jcrewfactory","jcrewfactorystore":"jcrewfactory","bananarepublic":"bananarepublicfactory","gap":"gapfactory","gapoutlet":"gapfactory",
  "polo":"poloralphlauren","poloralphlaurenfactorystore":"poloralphlauren","katespadenewyork":"katespade","katespadenewyorkoutlet":"katespade",
  "michaelkorsoutlet":"michaelkors","coachoutlet":"coach","hugoboss":"boss","bossoutlet":"boss","zwillingjahenckels":"zwilling","levis":"levis",
  "thecosmeticscompanystore":"thecosmeticscompanystore","cosmeticscompanystore":"thecosmeticscompanystore","anntaylor":"anntaylorfactory",
  "loftoutlet":"loft","nikefactorystore":"nike","nikeclearancestore":"nike","adidasoutletstore":"adidas","underarmourfactoryhouse":"underarmour",
  "fjallraven":"fjallraven","columbiasportswear":"columbia","columbiafactorystore":"columbia","thenorthfaceoutlet":"thenorthface","northface":"thenorthface",
  "tumioutlet":"tumi","samsoniteoutlet":"samsonite","carhartt":"carhartt","calvinkleinoutlet":"calvinklein","tommyhilfigeroutlet":"tommyhilfiger",
  "starbuckscoffee":"starbucks","theram":"theramsitdown","theramrestaurantbrewery":"theramsitdown","ramrestaurantbrewery":"theramsitdown"};
function norm(s){
  s=String(s||"").toLowerCase();
  try{s=s.normalize("NFD").replace(/[̀-ͯ]/g,"");}catch(e){}
  s=s.replace(/&/g,"and").replace(/[^a-z0-9 ]/g,"").replace(/\b(outlet|outlets|factory store|store|company store)\b/g,function(m){return m==="company store"?"companystore":"";});
  s=s.replace(/\s+/g,"");
  return ALIAS[s]||s;
}
var byNorm={};
stores.forEach(function(o){var n=norm(o.name.replace(/\s*\(.*\)$/,""));byNorm[n]=byNorm[n]||[];byNorm[n].push(o);});

/* ---------- geometry ---------- */
function rad(d){return d*Math.PI/180;}
function dist(a,b){var R=6371000,dLat=rad(b[0]-a[0]),dLon=rad(b[1]-a[1]);var h=Math.sin(dLat/2)*Math.sin(dLat/2)+Math.cos(rad(a[0]))*Math.cos(rad(b[0]))*Math.sin(dLon/2)*Math.sin(dLon/2);return 2*R*Math.asin(Math.sqrt(h));}
function bearing(a,b){var y=Math.sin(rad(b[1]-a[1]))*Math.cos(rad(b[0])),x=Math.cos(rad(a[0]))*Math.sin(rad(b[0]))-Math.sin(rad(a[0]))*Math.cos(rad(b[0]))*Math.cos(rad(b[1]-a[1]));return (Math.atan2(y,x)*180/Math.PI+360)%360;}
var DIRS=["north","northeast","east","southeast","south","southwest","west","northwest"];
function dirWord(b){return DIRS[Math.round(b/45)%8];}
function walk(o){if(!me||o.lat==null)return null;var m=dist(me,[o.lat,o.lon])*DETOUR;return {m:m,min:Math.max(1,Math.round(m/WALK)),b:bearing(me,[o.lat,o.lon])};}
function fmtM(m){return m<1000?(Math.round(m/10)*10)+" m":(m/1000).toFixed(1)+" km";}

/* ---------- map ---------- */
var map=L.map("map",{zoomControl:false,attributionControl:true}).setView(CENTER,17);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'}).addTo(map);
var pins=L.layerGroup().addTo(map), youMk=null, accC=null, line=null, selMk=null, follow=true;
map.on("dragstart",function(){follow=false;});

function pinStyle(o){return {radius:o.list?7:5,weight:2,color:"#ffffff",fillColor:o.deal&&o.kind==="bf"?"#a8530b":o.list?"#1d6b58":"#7d8d91",fillOpacity:state.visited[o.name]?0.35:0.95};}
function drawPins(){
  pins.clearLayers();
  visible().forEach(function(o){
    if(o.lat==null)return;
    var c=L.circleMarker([o.lat,o.lon],pinStyle(o)).addTo(pins);
    c.on("click",function(){openDetail(o);});
  });
}

/* ---------- GPS ---------- */
var watchId=null;
function setGps(cls,txt){$("gdot").className="gdot "+cls;$("gpsTxt").textContent=txt;}
function startGps(){
  if(!("geolocation" in navigator)){showHelp("nogeo");return;}
  if(!window.isSecureContext){showHelp("insecure");return;}
  setGps("","Finding you…");
  if(watchId!=null)navigator.geolocation.clearWatch(watchId);
  watchId=navigator.geolocation.watchPosition(onPos,onErr,{enableHighAccuracy:true,maximumAge:5000,timeout:20000});
  askCompass();
}
function onPos(p){
  var first=!me;
  me=[p.coords.latitude,p.coords.longitude];
  var acc=Math.round(p.coords.accuracy||0);
  setGps("on","GPS on · ±"+acc+" m");
  if(!youMk){
    youMk=L.marker(me,{icon:L.divIcon({className:"",html:'<div class="you"></div>',iconSize:[20,20],iconAnchor:[10,10]}),keyboard:false,interactive:false,zIndexOffset:1000}).addTo(map);
    accC=L.circle(me,{radius:acc,weight:1,color:"#2f6fd6",fillColor:"#2f6fd6",fillOpacity:.12,interactive:false}).addTo(map);
  }else{youMk.setLatLng(me);accC.setLatLng(me).setRadius(acc);}
  if(first||follow){map.setView(me,Math.max(map.getZoom(),18),{animate:!first});}
  if(dist(me,CENTER)>3000&&first)toast("You look far from the mall. Distances will make sense once you're there.");
  refresh();
}
function onErr(e){
  if(e.code===1){setGps("bad","Location is off");showHelp("denied");}
  else if(e.code===3){setGps("bad","Still looking…");}
  else{setGps("bad","No GPS signal");}
}
function askCompass(){
  function on(ev){
    var h=ev.webkitCompassHeading!=null?ev.webkitCompassHeading:(ev.absolute&&ev.alpha!=null?360-ev.alpha:null);
    if(h!=null){heading=h;if(selected)renderArrow();}
  }
  try{
    if(window.DeviceOrientationEvent&&typeof DeviceOrientationEvent.requestPermission==="function"){
      DeviceOrientationEvent.requestPermission().then(function(r){if(r==="granted")window.addEventListener("deviceorientation",on,true);}).catch(function(){});
    }else if(window.DeviceOrientationEvent){
      window.addEventListener("deviceorientationabsolute",on,true);window.addEventListener("deviceorientation",on,true);
    }
  }catch(e){}
}

/* ---------- store positions from OpenStreetMap ---------- */
function overpassQuery(){
  return '[out:json][timeout:25];'+
    'nwr["name"~"Seattle Premium Outlets",i](48.05,-122.26,48.14,-122.12)->.m;'+
    '.m out center tags;'+
    '.m map_to_area->.a;'+
    '(nwr["shop"](area.a);nwr["amenity"~"^(restaurant|fast_food|cafe|ice_cream|toilets)$"](area.a);nwr["shop"](around.m:60);nwr["amenity"~"^(restaurant|fast_food|cafe)$"](around.m:150););'+
    'out center tags;';
}
function fetchOsm(i){
  i=i||0;
  if(i>=OVERPASS.length)return Promise.reject(new Error("map data unavailable"));
  return fetch(OVERPASS[i],{method:"POST",body:"data="+encodeURIComponent(overpassQuery()),headers:{"Content-Type":"application/x-www-form-urlencoded"}})
    .then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();})
    .catch(function(){return fetchOsm(i+1);});
}
function applyOsm(data){
  var els=(data&&data.elements)||[], mall=null, n=0;
  els.forEach(function(e){
    var t=e.tags||{}, lat=e.lat!=null?e.lat:(e.center&&e.center.lat), lon=e.lon!=null?e.lon:(e.center&&e.center.lon);
    if(lat==null||!t.name)return;
    if(/seattle premium outlets/i.test(t.name)){mall=[lat,lon];return;}
    var keys=[norm(t.name)];if(t.brand)keys.push(norm(t.brand));
    for(var k=0;k<keys.length;k++){
      var hit=byNorm[keys[k]];
      if(hit){hit.forEach(function(o){if(o.lat==null||o.approx){o.lat=lat;o.lon=lon;o.approx=false;n++;}});break;}
    }
  });
  if(mall)CENTER=mall;
  // Stores the map data doesn't have: place them at the middle of their stretch of the mall.
  var zs={};
  stores.forEach(function(o){if(o.lat!=null&&!o.approx){var z=zs[o.zone]=zs[o.zone]||[0,0,0];z[0]+=o.lat;z[1]+=o.lon;z[2]++;}});
  stores.forEach(function(o){var z=zs[o.zone];if(o.lat==null&&z){o.lat=z[0]/z[2];o.lon=z[1]/z[2];o.approx=true;}});
  return n;
}
function loadOsm(){
  var c=load(OSMKEY,null);
  if(c&&c.t&&Date.now()-c.t<OSM_TTL&&c.d){applyOsm(c.d);afterOsm(true);}
  fetchOsm().then(function(d){
    // keep only what we need before caching
    var slim={elements:(d.elements||[]).map(function(e){return {lat:e.lat,lon:e.lon,center:e.center,tags:{name:(e.tags||{}).name,brand:(e.tags||{}).brand}};})};
    save(OSMKEY,{t:Date.now(),d:slim});
    stores.forEach(function(o){o.lat=null;o.lon=null;o.approx=false;});
    applyOsm(slim);afterOsm(false);
  }).catch(function(){if(!c)afterOsm(false,true);});
}
var osmMsg="";
function afterOsm(cached,failed){
  var exact=stores.filter(function(o){return o.lat!=null&&!o.approx;}).length;
  osmMsg=failed?"Store positions couldn't load. The list still works; use the Maps button to walk there.":
    exact+" stores placed from map data"+(stores.some(function(o){return o.approx;})?", the rest placed near their neighbours":"")+".";
  if(!me)map.setView(CENTER,17);
  refresh();
}

/* ---------- list ---------- */
var CHIPS=[["list","Our list"],["deal","Deals today"],["s","Sweaters"],["b","Bags"],["t","Boots"],["c","Scarves"],["j","His jackets"],["h","For him"],["y","Beauty"],["w","Bottles"],["f","Food"],["all","All stores"]];
function match(o){
  if(query){var q=norm(query);return norm(o.name).indexOf(q)>-1||o.name.toLowerCase().indexOf(query.toLowerCase())>-1;}
  var c=state.chip;
  if(c==="all")return true;
  if(c==="list")return o.list;
  if(c==="deal")return !!o.deal;
  return o.tags.indexOf(c)>-1;
}
function visible(){return stores.filter(match);}
function sorted(arr){
  return arr.slice().sort(function(a,b){
    var va=state.visited[a.name]?1:0,vb=state.visited[b.name]?1:0;if(va!==vb)return va-vb;
    var wa=walk(a),wb=walk(b);
    if(wa&&wb)return wa.m-wb.m;if(wa)return -1;if(wb)return 1;
    if(state.chip==="deal"&&a.kind!==b.kind)return a.kind==="bf"?-1:1;
    return a.name.localeCompare(b.name);
  });
}
function renderChips(){
  var box=$("chips");box.textContent="";
  CHIPS.forEach(function(c){
    var b=mk("button","chip",c[1]);b.type="button";b.setAttribute("aria-pressed",String(!query&&state.chip===c[0]));
    b.onclick=function(){state.chip=c[0];query="";$("q").value="";save(KEY,state);refresh();};
    box.appendChild(b);
  });
}
function dealText(o){return o.deal.replace(" with Simon+"," (Simon+)");}
function renderList(){
  var arr=sorted(visible()),ul=$("list");ul.textContent="";
  var left=arr.filter(function(o){return !state.visited[o.name];}).length;
  $("count").textContent=(query?"Matches":"Showing")+" "+arr.length+(arr.length===1?" store":" stores")+(left<arr.length?" · "+(arr.length-left)+" visited":"")+(me?" · closest first":" · turn on GPS to sort by distance")+(osmMsg?". "+osmMsg:"");
  if(!arr.length){ul.appendChild(mk("li","empty","No store matches that. Try another name."));return;}
  arr.forEach(function(o){
    var li=mk("li","row"+(state.visited[o.name]?" done":"")),go=mk("button","go");go.type="button";
    var d=mk("span","dist"),w=walk(o);
    if(w){d.appendChild(mk("b","",String(w.min)));d.appendChild(mk("small","","min"));}else{d.appendChild(mk("b","","·"));d.appendChild(mk("small","",o.suite?"#"+o.suite:""));}
    var info=mk("span","info"),nm=mk("span","nm",o.name);if(o.list)nm.appendChild(mk("span","star","List"));
    var meta=mk("span","meta");
    if(o.deal){meta.appendChild(mk("span","dl",(o.kind==="bf"?"Today: ":"")+dealText(o)));}
    else meta.textContent=(w?fmtM(w.m)+" "+dirWord(w.b):"")+(o.note?(w?" · ":"")+o.note:"");
    info.appendChild(nm);info.appendChild(meta);go.appendChild(d);go.appendChild(info);
    go.onclick=function(){openDetail(o);};
    var v=mk("button","vis");v.type="button";v.setAttribute("aria-pressed",String(!!state.visited[o.name]));v.setAttribute("aria-label",(state.visited[o.name]?"Unmark ":"Mark ")+o.name+" as visited");v.appendChild(mk("i"));
    v.onclick=function(){toggleVisited(o);};
    li.appendChild(go);li.appendChild(v);ul.appendChild(li);
  });
}
function nextStop(){
  var pool=stores.filter(function(o){return o.list&&!state.visited[o.name]&&o.lat!=null;});
  if(!pool.length)return null;
  return sorted(pool)[0];
}
function renderNext(){
  var b=$("nextBtn"),o=nextStop();
  b.textContent="";
  if(!o){b.appendChild(document.createTextNode(stores.some(function(s){return s.list&&!state.visited[s.name];})?"Turn on GPS to find your next stop":"Every store on your list is done"));b.onclick=me?null:startGps;return;}
  var w=walk(o);
  b.appendChild(document.createTextNode(me?"Next closest: "+o.name:"Start with "+o.name));
  if(w)b.appendChild(mk("small","",w.min+" min walk"));
  b.onclick=function(){openDetail(o);};
}
function toggleVisited(o){
  if(state.visited[o.name])delete state.visited[o.name];else state.visited[o.name]=true;
  save(KEY,state);refresh();
}

/* ---------- detail ---------- */
function mapsQuery(o){return encodeURIComponent(o.zone==="Lot"?o.name.replace(" (sit-down)"," Restaurant & Brewery")+" Tulalip WA":o.name+", Seattle Premium Outlets, Tulalip, WA");}
function openDetail(o){
  selected=o;follow=false;
  $("browse").hidden=true;var d=$("detail");d.hidden=false;renderDetail();
  if(o.lat!=null){
    if(me)map.fitBounds(L.latLngBounds([me,[o.lat,o.lon]]).pad(0.35),{maxZoom:19});else map.setView([o.lat,o.lon],18);
  }
  window.scrollTo(0,0);
}
function closeDetail(){
  selected=null;$("detail").hidden=true;$("browse").hidden=false;
  if(line){map.removeLayer(line);line=null;}if(selMk){map.removeLayer(selMk);selMk=null;}
  follow=true;if(me)map.setView(me,map.getZoom());
}
function renderArrow(){
  var a=$("arrowSvg");if(!a||!selected)return;var w=walk(selected);if(!w)return;
  var rot=heading!=null?w.b-heading:w.b;a.style.transform="rotate("+rot+"deg)";
}
function renderDetail(){
  var o=selected,d=$("detail");if(!o)return;d.textContent="";
  var h=mk("div","dhead"),t=mk("div");t.appendChild(mk("h2","",o.name));
  t.appendChild(mk("p","note",(o.suite?"Suite "+o.suite:"")+(o.approx?" · position is approximate":"")));
  var x=mk("button","x","×");x.type="button";x.setAttribute("aria-label","Back to the list");x.onclick=closeDetail;
  h.appendChild(t);h.appendChild(x);d.appendChild(h);
  var w=walk(o),big=mk("div","big"),ar=mk("div","arrow");
  ar.innerHTML='<svg id="arrowSvg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l6 18-6-4-6 4z" fill="currentColor"/></svg>';
  var txt=mk("div");
  if(w){txt.appendChild(mk("b","",w.min+" min"));txt.appendChild(mk("span","",fmtM(w.m)+" "+dirWord(w.b)+(heading!=null?" · arrow points the way":"")));}
  else if(o.lat==null){txt.appendChild(mk("b","","Not on the map"));txt.appendChild(mk("span","","Use the Maps button below"));}
  else{txt.appendChild(mk("b","","Turn on GPS"));txt.appendChild(mk("span","","to see how far it is"));}
  big.appendChild(ar);big.appendChild(txt);d.appendChild(big);
  if(o.deal){var tag=mk("span","dealtag "+(o.kind==="bf"?"bf":o.kind==="app"?"app":""),(o.kind==="bf"?"Today: ":"")+o.deal);d.appendChild(tag);}
  if(o.note)d.appendChild(mk("p","note",o.note));
  var g=mk("a","btn gps","Walk there in Google Maps");g.href="https://www.google.com/maps/dir/?api=1&destination="+mapsQuery(o)+"&travelmode=walking";g.target="_blank";g.rel="noopener";d.appendChild(g);
  var btns=mk("div","btns");
  var v=mk("button","btn "+(state.visited[o.name]?"sec":"pri"),state.visited[o.name]?"Visited ✓":"Mark visited");v.type="button";
  v.onclick=function(){toggleVisited(o);};
  var r=mk("button","btn sec","What to check");r.type="button";r.onclick=function(){openRules(o);};
  btns.appendChild(v);btns.appendChild(r);d.appendChild(btns);
  var links=mk("div","foot"),ap=mk("a","link","Use Apple Maps instead");ap.href="https://maps.apple.com/?daddr="+mapsQuery(o)+"&dirflg=w";ap.target="_blank";ap.rel="noopener";links.appendChild(ap);d.appendChild(links);
  if(!me){var gb=mk("button","btn sec","Turn on GPS");gb.type="button";gb.style.marginTop="8px";gb.onclick=startGps;d.appendChild(gb);}
  // map line
  if(line){map.removeLayer(line);line=null;}if(selMk){map.removeLayer(selMk);selMk=null;}
  if(o.lat!=null){
    selMk=L.circleMarker([o.lat,o.lon],{radius:10,weight:3,color:"#ffffff",fillColor:"#13222a",fillOpacity:1}).addTo(map)
      .bindTooltip(o.name,{permanent:true,direction:"top",offset:[0,-10],className:"pinlbl"});
    if(me)line=L.polyline([me,[o.lat,o.lon]],{color:"#2f6fd6",weight:4,dashArray:"6 8",opacity:.9,interactive:false}).addTo(map);
  }
  renderArrow();
}

/* ---------- modals ---------- */
function openModal(title){
  var m=$("modal");m.textContent="";
  var h=mk("div","dhead"),t=mk("h2","",title);t.id="modalTitle";
  var x=mk("button","x","×");x.type="button";x.setAttribute("aria-label","Close");x.onclick=closeModal;
  h.appendChild(t);h.appendChild(x);m.appendChild(h);$("veil").hidden=false;x.focus();return m;
}
function closeModal(){$("veil").hidden=true;}
$("veil").addEventListener("click",function(e){if(e.target===this)closeModal();});
document.addEventListener("keydown",function(e){if(e.key==="Escape")closeModal();});
function rule(title,items,bad){var r=mk("div","rule");r.appendChild(mk("h3","",title));var u=mk("ul");items.forEach(function(t){u.appendChild(mk("li","",t));});(bad||[]).forEach(function(t){u.appendChild(mk("li","no",t));});r.appendChild(u);return r;}
function para(title,text){var r=mk("div","rule");r.appendChild(mk("h3","",title));r.appendChild(mk("p","",text));return r;}
function openRules(o){
  var m=openModal(o&&o.name?"What to check at "+o.name:"Tag rules"),w=mk("div","rules"),t=o&&o.tags?o.tags:"sbtc";
  if(t.indexOf("s")>-1)w.appendChild(rule("Sweaters",["80% or more merino, cotton or cashmere","Machine washable","Rub test: pilling now means pilling later"],["No acrylic","Not polyester-heavy"]));
  if(t.indexOf("b")>-1)w.appendChild(rule("Bags",["Real leather, or a well-made synthetic","Smooth zippers, even stitching, solid hardware"]));
  if(t.indexOf("t")>-1)w.appendChild(rule("Chelsea boots",["Try on with your usual socks","Grippy sole for wet streets"]));
  if(t.indexOf("c")>-1)w.appendChild(rule("Scarves",["Wool or a wool blend"],["Not all acrylic"]));
  w.appendChild(rule("At the till",["Ask if it's mainline or made for outlet","Show your Simon+ offer before you pay","Ask the return policy; outlet returns usually go back to an outlet"]));
  m.appendChild(w);
}
function openInfo(){
  var m=openModal("How this works"),w=mk("div","rules");
  w.appendChild(para("Your location","GPS runs on your phone and is never sent anywhere. The page only downloads map tiles and store positions from OpenStreetMap."));
  w.appendChild(para("Walking times","Straight-line distance plus a quarter for corners, at an easy pace. Store pins come from OpenStreetMap; a store marked approximate is placed near its neighbours."));
  w.appendChild(para("Deals","Posted for this mall for Black Friday 2026, checked Nov 27. Stores can exclude items, so check the sign at the door. Simon+ offers are free in the Simon app; show the offer at the till."));
  w.appendChild(para("Hours","Black Friday 5 AM to 10 PM. Saturday 9 AM to 9 PM."));
  m.appendChild(w);
}
function showHelp(kind){
  var m=openModal(kind==="denied"?"Location is turned off":"GPS isn't available"),w=mk("div","rules");
  if(kind==="denied"){
    w.appendChild(rule("On iPhone",["Settings › Privacy & Security › Location Services: on","Scroll to Safari Websites (or Chrome) › While Using the App, Precise Location on","Come back here and tap Turn on GPS"]));
    w.appendChild(para("Or for this page only","In Safari tap the aA button › Website Settings › Location › Allow."));
  }else if(kind==="insecure"){
    w.appendChild(para("Open the secure link","GPS only works on an https:// address. Open the page from its https link."));
  }else{
    w.appendChild(para("This browser has no GPS","Use Safari or Chrome on your phone."));
  }
  w.appendChild(para("Without GPS","The list and the Maps buttons still work."));
  m.appendChild(w);
}
var toastT=null;
function toast(msg){var t=$("toast");if(!t){t=mk("div","toast");t.id="toast";t.setAttribute("role","status");document.body.appendChild(t);}t.textContent=msg;t.hidden=false;clearTimeout(toastT);toastT=setTimeout(function(){t.hidden=true;},5000);}

/* ---------- wiring ---------- */
function refresh(){renderChips();renderNext();renderList();drawPins();if(selected)renderDetail();}
$("gpsBtn").onclick=startGps;
$("meBtn").onclick=function(){if(!me){startGps();return;}follow=true;map.setView(me,18);};
$("q").addEventListener("input",function(){query=this.value.trim();refresh();});
$("rulesBtn").onclick=function(){openRules(null);};
$("infoBtn").onclick=openInfo;

refresh();
loadOsm();
// If location was already allowed, start right away; otherwise wait for a tap (iPhone needs a tap for the compass).
try{
  if(navigator.permissions&&navigator.permissions.query){
    navigator.permissions.query({name:"geolocation"}).then(function(p){if(p.state==="granted")startGps();}).catch(function(){});
  }
}catch(e){}
})();
