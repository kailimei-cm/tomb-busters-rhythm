"use strict";
const $ = id => document.getElementById(id);
const canvas = $("scene"), brush = canvas.getContext("2d");
const mouthVideo = $("sensor");
const timing = { perfect: .095, good: .25, mouthHold: .22, touchHold: .09 };
const hitZone = { x: .535, y: .77, rx: .205, ry: .055 };
let state = "home", generation = 0, control = "touch";
let context, buffer, chart, source, origin = 0, frozen = -1.6;
let clockMode = "web";
let tapForSound=false, unlockingSound=false, preferMedia=false;
const music = $("track");
let events = [], clouds = [], score = 0, combo = 0, best = 0, counts = {};
let gesture = null, held = null, swingAt = -10, swingDuration = .26, verdict = null;

let width = 1, height = 1, mouthShown = null;
let stream, tracker, trackerDownload, lastFrame = -1, frameRequest = null;
let baseline = .045, filtered = null, mouthIsOpen = false, needsClosed = true, facePresent = false;

const {text:tr, label:setLabel, number:formatNumber}=GameLocale;
function uiErrorKey(error, fallback) {
    return Object.hasOwn(gameMessages.en,error.message) ? error.message : fallback;
}
function panel(title, message, action, callback) {
    setLabel($("modalTitle"),title);
    setLabel($("message"),message);
    setLabel($("continue"),action);
    $("continue").onclick = callback;
    $("modal").hidden = false;
}
function now() {
    if (state !== "playing") return frozen;
    if (clockMode === "media") return music.ended ? chart.duration : music.currentTime;
    if (clockMode === "silent") return performance.now()/1000 - origin;
    return context.currentTime - origin;
}
function stopSound() {
    if (!music.paused) music.pause();
    if (!source) return;
    source.stop();
    source.disconnect();
    source = null;
}
function startSound(at) {
    stopSound();
    origin = context.currentTime - at;
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(context.currentTime + Math.max(0, -at), Math.max(0, at));
}
async function loadAudio() {
    if (buffer) return;
    const url = $("track").getAttribute("src");
    let bytes;
    if (url.startsWith("data:")) {
        const encoded = url.slice(url.indexOf(",")+1);
        bytes = typeof Uint8Array.fromBase64 === "function"
            ? Uint8Array.fromBase64(encoded).buffer
            : Uint8Array.from(atob(encoded), char => char.charCodeAt(0)).buffer;
    } else {
        const response = await fetch(url);
        if (!response.ok) throw Error("assetsFailed");
        bytes = await response.arrayBuffer();
    }
    buffer = await context.decodeAudioData(bytes);
    if (buffer.duration < 24.95) { buffer = null; throw Error("assetsFailed"); }
}
async function loadChart() {
    if (!chart) {
        const embedded = $("chart").textContent.trim();
        chart = embedded ? JSON.parse(embedded) : await (await fetch("audio/beatmap.json")).json();
    }
}
function setMascot(isOpen) {
    if (mouthShown === isOpen) return;
    mouthShown = isOpen;
    $("mascot").src = $(isOpen ? "open" : "closed").src;
}
const faceView=$("faceView"), mirrorBrush=faceView.getContext("2d");
let showFace=false;
function clearMirror(){mirrorBrush.clearRect(0,0,faceView.width,faceView.height);}
function updatePreview(){
    const available=!!stream && control==="mouth";
    $("viewToggle").hidden=!available;
    setLabel($("viewToggle"),showFace ? "showPanda" : "showFace");
    $("viewToggle").setAttribute("aria-pressed",String(showFace));
    $("mascot").hidden=available && showFace;
    faceView.hidden=!$("mascot").hidden;
    clearMirror();
}
$("viewToggle").onclick=()=>{
    if(!stream || state!=="playing")return;
    showFace=!showFace;updatePreview();
};
function drawFaceMirror(face) {
    if (!showFace) return;
    const w=mouthVideo.videoWidth, h=mouthVideo.videoHeight;
    if (!w || !h) return;
    const cw=faceView.width, ch=faceView.height;
    let scale=Math.min(cw/w,ch/h), cx=w/2, cy=h/2;
    if (face) {
        // Frame the face oval, with room above the forehead and around the chin.
        // Keep the camera centre fixed unless a face would leave the glass.
        const outline=[10,338,284,454,397,152,172,234,54,109];
        let left=w,right=0,top=h,bottom=0;
        for(const i of outline){
            const point=face[i];
            left=Math.min(left,point.x*w);right=Math.max(right,point.x*w);
            top=Math.min(top,point.y*h);bottom=Math.max(bottom,point.y*h);
        }
        const fw=right-left, fh=bottom-top;
        if(fw>2 && fh>2){
            const paddedWidth=Math.max(fw*1.65,h*.78*cw/ch);
            const paddedHeight=Math.max(fh*1.55,h*.78);
            scale=Math.min(cw/paddedWidth,ch/paddedHeight);
            const slackX=(cw/scale-fw*1.65)/2, slackY=(ch/scale-fh*1.55)/2;
            const faceX=(left+right)/2, faceY=(top+bottom)/2-fh*.08;
            cx=Math.max(faceX-slackX,Math.min(cx,faceX+slackX));
            cy=Math.max(faceY-slackY,Math.min(cy,faceY+slackY));
        }
    }
    clearMirror();
    mirrorBrush.save();
    mirrorBrush.translate(cw/2,ch/2);
    mirrorBrush.scale(-scale,scale);
    mirrorBrush.drawImage(mouthVideo,-cx,-cy,w,h);
    mirrorBrush.restore();
}
function stopMouthFrames(){
    if(frameRequest!==null) mouthVideo.cancelVideoFrameCallback(frameRequest);
    frameRequest=null;
}
function startMouthFrames(){
    stopMouthFrames();
    if(control!=="mouth" || !stream || !mouthVideo.requestVideoFrameCallback)return;
    const frame=(ts,meta)=>{
        frameRequest=null;
        if(state!=="playing" || !stream)return;
        cameraUpdate(meta.captureTime ?? meta.presentationTime ?? ts);
        if(stream && state==="playing")frameRequest=mouthVideo.requestVideoFrameCallback(frame);
    };
    frameRequest=mouthVideo.requestVideoFrameCallback(frame);
}
function releaseCamera() {
    stopMouthFrames();
    trackerDownload?.abort();
    trackerDownload = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    if (mouthVideo.srcObject) mouthVideo.srcObject = null;
    lastFrame = -1;
    filtered = null;
    facePresent = mouthIsOpen = false;
    needsClosed=true;showFace=false;updatePreview();
    setMascot(false);
}
async function downloadBlob(url, signal, progress) {
    const response=await fetch(url,{signal});
    if (!response.ok) throw Error("cameraUnavailable");
    if (!response.body?.getReader) return response.blob();
    const reader=response.body.getReader(), parts=[];
    while (true) {
        const {done,value}=await reader.read();
        if (done) break;
        parts.push(value);progress(value.byteLength);
    }
    return new Blob(parts);
}
async function getTracker(token) {
    if (tracker) return tracker;
    const base=location.protocol==="file:" ? "https://kailimei-cm.github.io/tomb-busters-rhythm/" : document.baseURI;
    const root=new URL("vendor/mediapipe-0.10.18/",base).href;
    const controller=new AbortController();
    trackerDownload=controller;
    let wasmURL, bytes=0, displayed=-1;
    function progress(size) {
        bytes+=size;
        const tenths=Math.floor(bytes/104857.6);
        if(token===generation && tenths!==displayed){
            displayed=tenths;
            setLabel($("message"),"downloading",{n:tenths/10});
        }
    }
    try {
        const {FilesetResolver,FaceLandmarker}=await import(root+"vision_bundle.js");
        const files=await FilesetResolver.forVisionTasks(root+"wasm");
        const compressed=typeof DecompressionStream==="function";
        const [wasm,model]=await Promise.all([
            downloadBlob(files.wasmBinaryPath+(compressed?".gz":""),controller.signal,progress),
            downloadBlob(root+"face_landmarker.task",controller.signal,progress)
        ]);
        if(token!==generation) return;
        setLabel($("message"),"initializing");
        // Some servers transparently decode .gz responses. Check the signature before inflating.
        const prefix=new Uint8Array(await wasm.slice(0,2).arrayBuffer());
        const binary=prefix[0]===31 && prefix[1]===139
            ? await new Response(wasm.stream().pipeThrough(new DecompressionStream("gzip"))).blob() : wasm;
        wasmURL=URL.createObjectURL(new Blob([binary],{type:"application/wasm"}));
        const detector=await FaceLandmarker.createFromOptions({...files,wasmBinaryPath:wasmURL},{
            baseOptions:{modelAssetBuffer:new Uint8Array(await model.arrayBuffer())},
            runningMode:"VIDEO",numFaces:1
        });
        if(token!==generation){detector.close();return;}
        tracker=detector;
        return tracker;
    } finally {
        controller.abort();
        if (wasmURL) URL.revokeObjectURL(wasmURL);
        if (trackerDownload===controller) trackerDownload=null;
    }
}
function sampleRatio(timestamp) {
    if (mouthVideo.readyState < 2 || !tracker || mouthVideo.currentTime === lastFrame) return undefined;
    lastFrame = mouthVideo.currentTime;
    const face = tracker.detectForVideo(mouthVideo, timestamp).faceLandmarks[0];
    drawFaceMirror(face);
    if (!face) return null;
    const distance = (a,b) => Math.hypot((a.x-b.x)*mouthVideo.videoWidth, (a.y-b.y)*mouthVideo.videoHeight);
    return distance(face[13],face[14]) / Math.max(1,distance(face[61],face[291]));
}
async function calibrate(token) {
    if (!navigator.mediaDevices?.getUserMedia) {
        throw Error("cameraUnavailable");
    }
    const camera = await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:"user",width:{ideal:480},height:{ideal:360},frameRate:{ideal:30,max:60}}});
    if (generation !== token) { camera.getTracks().forEach(t => t.stop()); return; }
    stream = camera;
    mouthVideo.srcObject = stream;
    setLabel($("message"),"connected");
    await Promise.all([mouthVideo.play(),getTracker(token)]);
    if (generation !== token) return;
    setLabel($("message"),"calibrate");
    const samples = [];
    const deadline = performance.now()+20000;
    while (generation === token && samples.length < 7) {
        await new Promise(r => setTimeout(r,65));
        if (generation !== token) return;
        if(performance.now()>deadline) throw Error("calTimeout");
        const ratio = sampleRatio(performance.now());
        if (ratio != null) samples.push(ratio);
        else if (ratio === null) samples.length = 0;
    }
    if (generation === token) {
        samples.sort((a,b)=>a-b);
        baseline = Math.min(.18,samples[3]);
        needsClosed=false;
        facePresent = true;
    }
}
let lastFaceFrame=0;
function cameraUpdate(capturedAt) {
    if (!stream)return;
    const ts=performance.now();
    const frameTime=now()-Math.max(0,Math.min(.08,(ts-capturedAt)/1000));
    let ratio;
    try { ratio=sampleRatio(ts); }
    catch { loseFace(); releaseCamera();control="touch";setLabel($("mode"),"touch");return; }
    if(ratio===undefined)return;
    lastFaceFrame=ts;
    if(ratio===null){loseFace();return;}
    facePresent=true;
    // Strong transitions take effect on this frame. Separate thresholds suppress chatter near rest.
    filtered=filtered===null ? ratio : .92*ratio+.08*filtered;
    const open=mouthIsOpen ? filtered>baseline+.065 : filtered>baseline+.145;
    if(needsClosed && !open)needsClosed=false;
    if(open!==mouthIsOpen){
        mouthIsOpen=open;setMascot(open);
        if(!needsClosed){
            if(open)press("mouth",frameTime);
            else release("mouth",frameTime);
        }
    }
    if(gesture?.owner==="mouth" && open){acquireHold(frameTime);updateHold(frameTime);}
    const label=open ? "open" : "closed";
    setLabel($("mode"),label);
}
function loseFace(stalled=false) {
    if (gesture?.owner==="mouth") cancelInput(true);
    facePresent=mouthIsOpen=false;filtered=null;needsClosed=true;
    setMascot(false);if(stalled)clearMirror();setLabel($("mode"),"findFace");
}
function newRound() {
    events = chart.notes.map(note=>({...note,status:"ready"}));
    clouds = [];
    score = combo = best = 0;
    counts = {PERFECT:0,GOOD:0,MISS:0};
    held = gesture = verdict = null;
    swingAt = -10;
    frozen = -1.6;
}
function home() {
    generation++;
    stopSound(); releaseCamera();
    state="home"; frozen=-1.6; events=[]; clouds=[]; verdict=null; gesture=held=null;
    $("modal").hidden=$("results").hidden=$("hud").hidden=$("companion").hidden=true;
    $("cue").textContent="";
    $("home").hidden=false;
}
function bounded(promise, ms, message) {
    let timer;
    return Promise.race([promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error(message)),ms);
    })]).finally(()=>clearTimeout(timer));
}
async function prepareAudio() {
    const AudioEngine = window.AudioContext || window.webkitAudioContext;
    if (!AudioEngine) return false;
    try {
        context ||= new AudioEngine();
        context.onstatechange = () => {
            if (clockMode==="web" && state==="playing" && context.state!=="running") pauseGame();
        };
        await bounded(Promise.all([context.resume(),loadAudio()]),8000,"noAudio");
        return context.state==="running";
    } catch { return false; }
}
function showRound() {
    state="playing";
    $("modal").hidden=true;
    $("hud").hidden=$("companion").hidden=false;
    setLabel($("mode"),control==="mouth" ? "closed" : "touch");
    updatePreview();lastFaceFrame=performance.now();startMouthFrames();
    if(document.hidden) pauseGame();
}
async function startMedia(token, at) {
    if(token!==generation) return;
    state="loading"; clockMode="media";
    panel("openAudio","nativeAudio","home",home);
    try {
        music.currentTime=Math.max(0,at);
        await bounded(music.play(),5000,"noAudio");
        if(token===generation) showRound();
    } catch {
        if(token!==generation) return;
        music.pause();
        panel("noAudio","silentHint","playSilent",()=>{
            if(token!==generation) return;
            clockMode="silent";origin=performance.now()/1000-at;showRound();
        });
    }
}
function cameraMessage(error) {
    if(error.name==="NotAllowedError" || error.name==="SecurityError")
        return "cameraBlocked";
    if(error.name==="NotFoundError") return "noCamera";
    return uiErrorKey(error,"cameraUnavailable");
}
async function begin(mode, directTouch=false) {
    const token=++generation;
    state="loading";control=mode;tapForSound=false;preferMedia=false;
    $("home").hidden=$("results").hidden=$("hud").hidden=$("companion").hidden=true;
    $("cue").textContent="";
    const fallback=()=>begin("touch");
    panel("preparing",mode==="mouth" ? "permission" : "prepareSong",
        mode==="mouth" ? "touchPlay" : "home",mode==="mouth" ? fallback : home);
    try {
        stopSound();releaseCamera();
        // Both privileged calls start inside the initiating gesture, before awaiting any assets.
        const camera=mode==="mouth" ? bounded(calibrate(token),180000,"cameraSlow") : Promise.resolve();
        const audio=directTouch ? Promise.resolve(false) : prepareAudio();
        const images=Array.from($("art").querySelectorAll("img"),async img=>{
            if (!img.complete || !img.naturalWidth) await img.decode();
        });
        const assets=bounded(Promise.all([loadChart(),...images]),60000,"assetsFailed");
        const [,webAudio]=await Promise.all([camera,audio,assets]);
        if(token!==generation) return;
        newRound();
        if(directTouch){
            clockMode="silent";tapForSound=true;
            origin=performance.now()/1000-frozen;showRound();
        } else if(webAudio && context.state==="running") {
            clockMode="web";startSound(frozen);showRound();
        } else {
            panel("systemAudio","startHint","start",()=>startMedia(token,0));
        }
    } catch(error) {
        if(token!==generation) return;
        generation++;state="error";releaseCamera();
        panel(mode==="mouth" ? "cameraNotReady" : "notReady",
            mode==="mouth" ? cameraMessage(error) : uiErrorKey(error,"assetsFailed"),
            mode==="mouth" ? "touchPlay" : "retry",fallback);
    }
}
async function enableTouchSound() {
    if(!tapForSound || unlockingSound || state!=="playing") return;
    const token=generation;
    unlockingSound=true;
    try {
        if (!preferMedia && (window.AudioContext || window.webkitAudioContext)) {
            const ready=await prepareAudio();
            if(token!==generation || state!=="playing" || !tapForSound) return;
            if(!ready){preferMedia=true;return;}
            const offset=now();
            startSound(offset);clockMode="web";tapForSound=false;
        } else if(now()>=0) {
            music.currentTime=now();
            await music.play();
            if(token!==generation || state!=="playing" || !tapForSound) return;
            clockMode="media";tapForSound=false;
        }
    } catch { /* Touch input and the silent clock remain available while audio is blocked. */ }
    finally { unlockingSound=false; }
}
function pauseGame() {
    if (state!=="playing") return;
    frozen=now(); state="paused"; stopSound();
    cancelInput(false);
    if(held){ held.status="resumeHold"; held=null; }
    stopMouthFrames();clearMirror();mouthIsOpen=false;needsClosed=true;filtered=null;setMascot(false);
    panel("paused", "pauseHint", "resume", resumeGame);
}
async function resumeGame() {
    if (state!=="paused") return;
    const token=generation;
    state="resuming";
    try {
        if(clockMode==="web") await bounded(context.resume(),5000,"resumeFailed");
        if(token!==generation) return;
        for(const event of events) if(event.status==="resumeHold") {
            event.status="ready"; event.resumeFrom=frozen;
        }
        if(clockMode==="media") { await startMedia(token,frozen);return; }
        if(clockMode==="silent") origin=performance.now()/1000-frozen;
        else startSound(frozen);
        showRound();
    } catch { if(token===generation){ state="paused"; panel("resumeFailed","resumeHint","retry",resumeGame); } }
}
function multiplier(){ return 1+Math.min(3,Math.floor(combo/10)); }
function grade(event, result, t) {
    if(event.status==="done") return;
    event.status="done"; counts[result]++;
    verdict={text:result,at:t};
    if(result==="MISS"){combo=0;return;}
    combo++;best=Math.max(combo,best);
    const base=event.type==="hold" ? 400 : 300;
    score+=Math.round(base*(result==="PERFECT"?1:.65)*multiplier());
    const pos=position(event,t);
    clouds.push({at:t,x:pos.x/width,y:pos.y/height,size:pos.size/width});
    swingAt=t;swingDuration=.26;
}
function nearest(t, accept) {
    let target, closest=timing.good+.00001;
    for(const event of events){
        const delta=Math.abs(t-(event.resumeFrom??event.time));
        if(event.status==="ready" && accept(event) && delta<closest){closest=delta;target=event;}
    }
    return target;
}
function tap(t) {
    swingAt=t;swingDuration=.26;
    const target=nearest(t,e=>e.type!=="hold");
    if(target) grade(target,Math.abs(t-target.time)<=timing.perfect?"PERFECT":"GOOD",t);
}
function press(owner,t=now()) {
    if(state!=="playing" || gesture || t< -timing.good) return;
    // Opening the mouth reserves a possible hold; quick closures select their own tap.
    const target=nearest(t,event=>owner!=="mouth" || event.type==="hold");
    gesture={owner,at:t,holdTarget:target?.type==="hold"?target:null};
    if(owner!=="mouth" && !gesture.holdTarget) tap(t);
}
function acquireHold(t) {
    const event=gesture?.holdTarget;
    if(!event || event.status!=="ready" || t-gesture.at<(gesture.owner==="mouth"?timing.mouthHold:timing.touchHold)) return;
    event.status="holding";held=event;
    event.grade ||= Math.abs(gesture.at-event.time)<=timing.perfect ? "PERFECT":"GOOD";
    swingAt=t;swingDuration=.3;
}
function updateHold(t) {
    if(!held) return;
    if(t>=held.time+held.hold_duration) {grade(held,held.grade,t);held=null;}
}
function release(owner,t=now()) {
    if(state!=="playing" || gesture?.owner!==owner) return;
    acquireHold(t);updateHold(t);
    if(held){grade(held,"MISS",t);held=null;}
    else if(owner==="mouth" && t-gesture.at<timing.mouthHold) tap(t);
    gesture=null;
}
function cancelInput(miss) {
    if(miss && held){grade(held,"MISS",now());held=null;}
    gesture=null;
}
// One read/write transaction ranks a finished round and records it across tabs.
function recordDeviceRank(points) {
    return new Promise((resolve,reject)=>{
        const request=indexedDB.open("tomb-busters-rhythm-results",1);
        request.onupgradeneeded=()=>{
            const rounds=request.result.createObjectStore("rounds",{autoIncrement:true});
            rounds.createIndex("points","points");
        };
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
            const db=request.result;
            const tx=db.transaction("rounds","readwrite");
            const rounds=tx.objectStore("rounds");
            const higher=rounds.index("points").count(IDBKeyRange.lowerBound(points,true));
            rounds.add({points});
            tx.oncomplete=()=>{db.close();resolve(higher.result+1);};
            tx.onabort=()=>{db.close();reject(tx.error);};
        };
    });
}
function finish() {
    if(state!=="playing")return;
    frozen=25;state="result";stopSound();releaseCamera();
    $("hud").hidden=$("companion").hidden=true;$("cue").textContent="";
    $("results").hidden=false;$("shareText").hidden=true;
    setLabel($("finalScore"),"number",{n:score});
    $("shareStatus").hidden=true;
    setLabel($("finalRank"),"pending");
    setLabel($("rankScope"),"onDevice");
    const token=generation;
    recordDeviceRank(score).then(rank=>{
        if(token===generation)setLabel($("finalRank"),"rankValue",{n:rank});
    }).catch(()=>{
        if(token!==generation)return;
        setLabel($("finalRank"),"unavailable");setLabel($("rankScope"),"noHistory");
    });
    $("record").replaceChildren();
    for(const [label,value] of [...Object.entries(counts),["MAX COMBO",best]]) {
        const cell=document.createElement("div"), number=document.createElement("b"), name=document.createElement("small");
        setLabel(number,"number",{n:value});setLabel(name,label);cell.append(number,name);$("record").append(cell);
    }
}
async function shareScore() {
    const title=tr("inviteTitle");
    const text=title+" "+tr("shareLine",{n:score});
    const data={title,text};
    if(/^https?:$/.test(location.protocol)) data.url=location.href;
    try {
        if(navigator.share){await navigator.share(data);return;}
        if(navigator.clipboard){await navigator.clipboard.writeText([text,data.url].filter(Boolean).join(" "));$("shareStatus").hidden=false;return;}
    } catch(error){if(error.name==="AbortError")return;}
    $("shareText").hidden=false;$("shareText").value=[text,data.url].filter(Boolean).join(" ");$("shareText").select();
}

function resize() {
    width=canvas.clientWidth;height=canvas.clientHeight;
    const dpr=Math.min(devicePixelRatio||1,2);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    brush.setTransform(dpr,0,0,dpr,0,0);
}
function ready(img) { return img.complete && img.naturalWidth>0; }
function background() {
    const bg=$("bg");
    if(!ready(bg)) return;
    const scale=Math.max(width/bg.width,height/bg.height);
    const w=bg.width*scale,h=bg.height*scale;
    brush.drawImage(bg,(width-w)/2,(height-h)/2,w,h);
}
function pathAnchor() {
    const scale=Math.max(width/768,height/1376);
    return {x:width*.5,y:height*.5+(460-688)*scale};
}
function position(event,t) {
    const anchor=pathAnchor();
    const travel=height*hitZone.y-anchor.y;
    const rimDepth=width*hitZone.ry*.98/travel;
    const entry=event.time-timing.good;
    let depth;
    if(t<entry){
        const approach=Math.max(0,(t-event.spawn_time)/(entry-event.spawn_time));
        depth=(1-rimDepth)*Math.expm1(2.15*approach)/Math.expm1(2.15);
    }else{
        // Enter at the back rim, cross the centre on the beat, leave at the late limit.
        const crossing=Math.min((t-event.time)/timing.good,event.type==="hold" ? 0 : 1.4);
        depth=1+rimDepth*crossing;
    }
    return {x:anchor.x+(width*hitZone.x-anchor.x)*depth,y:anchor.y+travel*depth,
            size:width*(.027+.19*depth)};
}
function ellipse(x,y,rx,ry,color,stroke=false) {
    brush.beginPath();brush.ellipse(x,y,rx,ry,0,0,Math.PI*2);
    if(stroke){brush.strokeStyle=color;brush.stroke();}else{brush.fillStyle=color;brush.fill();}
}
function ring(t) {
    const x=width*hitZone.x,y=height*hitZone.y;
    const rx=width*hitZone.rx,ry=width*hitZone.ry;
    const pulse=(1+Math.cos(t*Math.PI*2*(chart?.bpm??128)/60))/2;
    ellipse(x,y,rx,ry,"rgba(40,32,29,.50)");
    brush.lineWidth=1.6;
    ellipse(x,y,rx,ry,"rgba(234,216,178,"+(.62+.25*pulse)+")",true);
    ellipse(x,y,rx*.86,ry*.81,"#aa8f7a",true);
    for(const sign of [-1,1]){
        const edge=x+sign*(rx+width*.018);
        brush.fillStyle="#d1b597";brush.beginPath();brush.moveTo(edge-sign*7,y);
        brush.lineTo(edge,y-3);brush.lineTo(edge+sign*4,y);brush.lineTo(edge,y+3);brush.closePath();brush.fill();
    }
}
function character(t,menu) {
    const hero=$("hero"),strip=$("swing");
    const h=Math.min(height*(menu ? .40 : .33),width*.68);
    const x=width*(menu ? .29 : .255),y=height*(menu ? .60 : .80);
    const age=t-swingAt;
    const wave=!menu && age>=0 && age<swingDuration;
    const breath=Math.sin(t*3.4)*h*.006;
    ellipse(x,y+1,h*.17,h*.032,"rgba(5,14,15,.45)");
    brush.save();brush.translate(x+(wave?Math.sin(age/swingDuration*Math.PI)*width*.07:0),y+breath);
    brush.scale(-1,1);
    if(wave && ready(strip)) {
        const frame=Math.min(7,Math.floor(age/swingDuration*8));
        brush.drawImage(strip,frame*180,0,180,320,-h*.3,-h*1.035,h*.6,h*1.07);
    } else if(ready(hero)){
        brush.drawImage(hero,-h*.36,-h,h*.8,h);
    }
    brush.restore();
}
// Soft-edged overlapping puffs give the purple spores a volume that expands, curls and clears.
function puff(x,y,r,alpha,bright) {
    if(r<.1 || alpha<=0)return;
    const grad=brush.createRadialGradient(x-r*.15,y-r*.17,0,x,y,r);
    grad.addColorStop(0,bright?"rgba(220,175,245,"+alpha+")":"rgba(157,97,200,"+alpha+")");
    grad.addColorStop(.52,"rgba(144,76,181,"+(alpha*.76)+")");
    grad.addColorStop(1,"rgba(102,55,134,0)");
    brush.fillStyle=grad;brush.fillRect(x-r,y-r,2*r,2*r);
}
function mushroom(x,y,size,opacity=1,squash=1) {
    const img=$("mushroom");if(!ready(img))return;
    const w=size*(2-squash),h=size*.80*squash;
    brush.save();brush.globalAlpha=opacity;
    ellipse(x,y+1,w*.34,w*.074,"rgba(4,14,15,.52)");
    brush.drawImage(img,12,26,448,396,x-w*.5,y-h,w,h);
    brush.restore();
}
function obstacle(event,t) {
    if(event.status==="done" || t<event.spawn_time) return;
    const {x,y,size}=position(event,t);
    if(event.type==="hold") {
        const remain=event.status==="holding"?Math.max(0,1-(t-event.time)/event.hold_duration):1;
        for(let i=0;i<6*remain;i++){
            const f=i/6;
            puff(x+Math.sin(t*6+i)*size*.12,y-size*(.63+f*.86),size*(.33-.1*f),.7-.34*f,true);
        }
    }
    mushroom(x,y,size);

}
function sporeImpact(cloud,t) {
    const age=t-cloud.at,life=.55;
    if(age<0 || age>=life)return;
    const f=age/life,x=cloud.x*width,y=cloud.y*height,size=cloud.size*width;
    const flash=Math.max(0,1-age/.15);
    if(flash>0)mushroom(x,y,size,flash,.76+.24*flash);
    const count=8;
    for(let i=0;i<count;i++) {
        const angle=i*2.40;
        const dx=Math.cos(angle)*size*(.12+f*.62);
        const dy=Math.sin(angle)*size*(.09+f*.27)-size*(.42+f*.57);
        puff(x+dx+Math.sin(f*5+angle)*size*.09,y+dy,size*(.15+f*.32),(.87-.79*f)*(1-f*f),i%3===0);
    }
    for(let i=0;i<7;i++){
        const angle=i*2.72;
        ellipse(x+Math.cos(angle)*size*f*.81,y-size*.45+Math.sin(angle)*size*f*.30-f*size*.39,
                size*.014*(1-f),size*.017*(1-f),"rgba(213,157,236,"+(.88*(1-f))+")");
    }
}
function drawFeedback(t){
    if(!verdict)return;
    const age=t-verdict.at;
    if(age<0 || age>.39)return;
    brush.save();brush.globalAlpha=Math.min(1,(.39-age)/.13);brush.textAlign="center";
    brush.font="bold "+Math.round(width*.061)+"px Georgia,serif";brush.shadowBlur=5;brush.shadowColor="#141021";
    const seal=$(verdict.text==="MISS"?"sealMiss":"sealHit");
    const size=width*.14;
    if(ready(seal))brush.drawImage(seal,width*.54-size/2,height*.68-age*20-size*.95,size,size*.51);
    brush.fillStyle=verdict.text==="MISS"?"#f2a39e":"#ffe2d8";
    brush.strokeStyle="#4e242c";brush.lineWidth=2.5;
    brush.strokeText(tr(verdict.text),width*.54,height*.68-age*20);
    brush.fillText(tr(verdict.text),width*.54,height*.68-age*20);brush.restore();
}
function hud(t) {
    $("score").textContent=formatNumber(score);$("combo").textContent=formatNumber(combo)+" · ×"+formatNumber(multiplier());
    $("time").textContent=formatNumber(Math.max(0,Math.ceil(chart.duration-Math.max(t,0))));
    $("progress").value=Math.max(0,t);
    $("guide").hidden=t>3.1 && !tapForSound;
    setLabel($("guide"),tapForSound ? "guideSound" : control==="mouth" ? "guideMouth" : "guideTouch");
    $("cue").textContent=t<0?formatNumber(Math.ceil(-t/.54)):"";
}
function gameLoop(ts) {
    const t=now();
    background();
    if(state==="home" || state==="loading" || state==="error") {
        character(ts/1000,true);
    } else {
        ring(t);
        if(state==="playing"){
            if(control==="mouth"){
                if(!mouthVideo.requestVideoFrameCallback)cameraUpdate(ts);
                if(!stream?.active || ts-lastFaceFrame>250)loseFace(true);
            }
            if(gesture?.owner!=="mouth"){acquireHold(t);updateHold(t);}
            for(const event of events){
                if(event.status==="ready" && gesture?.holdTarget!==event && t>(event.resumeFrom??event.time)+timing.good+(control==="mouth" ? .08 : 0)) grade(event,"MISS",t);
            }

        }
        character(t,false);
        for(let i=events.length-1;i>=0;i--)obstacle(events[i],t);
        clouds=clouds.filter(cloud=>t-cloud.at<.83);
        for(const cloud of clouds)sporeImpact(cloud,t);
        drawFeedback(t);
        if(state==="playing"){
            hud(t);
            if(t>=chart.duration) finish();
        }
    }
    requestAnimationFrame(gameLoop);
}
function bindStart(button,mode) {
    const enter=()=>{if(state==="home") begin(mode);};
    button.addEventListener("click",enter);
    button.addEventListener("touchend",event=>{
        if(event.touches.length || event.changedTouches.length!==1 || !event.cancelable) return;
        const finger=event.changedTouches[0],bounds=button.getBoundingClientRect();
        if(finger.clientX<bounds.left || finger.clientX>bounds.right ||
            finger.clientY<bounds.top || finger.clientY>bounds.bottom) return;
        event.preventDefault();
        enter();
    },{passive:false});
}
bindStart($("mouthStart"),"mouth");
bindStart($("touchStart"),"touch");
$("pause").onclick=pauseGame;
$("back").onclick=home;
$("retry").onclick=()=>begin(control);
$("share").onclick=shareScore;
canvas.addEventListener("pointerdown",e=>{
    if(!e.isPrimary || e.button!==0 || state!=="playing")return;
    canvas.setPointerCapture(e.pointerId);press(e.pointerId);
});
canvas.addEventListener("pointerup",e=>{release(e.pointerId);enableTouchSound();});
canvas.addEventListener("pointercancel",e=>{if(gesture?.owner===e.pointerId)cancelInput(true);});
document.addEventListener("keydown",e=>{
    if(e.code==="Escape" && state==="playing"){pauseGame();return;}
    if(!["Space","KeyF","KeyJ"].includes(e.code) || state!=="playing")return;
    e.preventDefault();if(!e.repeat){enableTouchSound();press(e.code);}
});
document.addEventListener("keyup",e=>release(e.code));
document.addEventListener("visibilitychange",()=>{if(document.hidden)pauseGame();});
window.addEventListener("pagehide",home);

if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas);
else window.addEventListener("resize",resize);
resize();setMascot(false);requestAnimationFrame(gameLoop);
$("mouthStart").disabled=$("touchStart").disabled=false;
setLabel($("bootStatus"),"ready");
if (new URLSearchParams(location.search).get("play")==="touch") begin("touch",true);

