import QtQuick
import QtQuick.Window
import Quickshell
import QtTest
import qs.theme
import qs.services
import qs.plugins
import qs.components
import qs.features.bar
import qs.shell
import "../logic/weather.mjs" as WeatherLogic

// Real built-in PluginHost/PlacementController, BarSlot and AttachedPopover with an in-memory
// forecast port. No real network, device, file store or desktop-session services are attached.
// This is a native placement fixture, not a full RightPanel or BarWindow compositor-shell replay.
ShellRoot {
    id: root
    property TestEvent input: TestEvent {}
    property var checks: []
    property var samples: []
    property var calls: []
    property int phase: 0
    property int capturePending: 0
    property var pendingGrabs: []
    property int frameCount: 0
    property bool completed: false
    property bool started: false
    readonly property bool rtl: Quickshell.env("PENTAD_RESTYLE_RTL") === "1"
    readonly property bool narrow: Quickshell.env("PENTAD_RESTYLE_NARROW") === "1"
    readonly property string appearance: Quickshell.env("PENTAD_GALLERY_APPEARANCE") === "light" ? "light" : "dark"
    readonly property bool reduced: Quickshell.env("PENTAD_GALLERY_REDUCED_MOTION") === "1"
    readonly property string outputPath: Quickshell.env("PENTAD_ARTIFACT_PATH")
    readonly property var settingsA: ({city: narrow || rtl ? "مدينة تجريبية طويلة للغاية على الجانب الشرقي" : "Fixture city",
            country: "Fixture country", region: "Fixture region", latitude: 50, longitude: 30, timezone: "UTC", units: "celsius",
            _zones: ["right"], "_size_right": "full"})
    readonly property var settingsB: ({city: "Second fixture city", country: "Fixture country", region: "", latitude: 45,
            longitude: 25, timezone: "UTC", units: "fahrenheit", _zones: ["left"], "_size_left": "label"})
    readonly property var placementList: ([
        {instanceId:"weather-a", moduleId:"pentad.weather", slot:"system", enabled:true, settings:root.settingsA},
        {instanceId:"weather-b", moduleId:"pentad.weather", slot:"telemetry", enabled:true, settings:root.settingsB},
        {instanceId:"clock-menu", moduleId:"pentad.clock", slot:"sidebar-right", enabled:true, settings:{}},
        {instanceId:"clock-bar", moduleId:"pentad.clock", slot:"navigation", enabled:true, settings:{}}
    ])
    property var placements: placementList
    function check(name, passed, detail) {
        checks.push({name:name, passed:passed === true, detail:detail === undefined ? "" : detail});
    }
    function record(op, key) { calls.push({op:op,key:key}); }
    function weatherValue(temperature) {
        return {temperature:temperature,apparent:temperature-1,windKmh:9,code:2,isDay:true,
            updatedAt:Date.UTC(2026,9,12,12,0,0), days:[{date:"2026-10-12",min:10,max:20,code:2},
                {date:"2026-10-13",min:11,max:21,code:3},{date:"2026-10-14",min:12,max:22,code:61}]};
    }
    function state(status, value, message) { return {status:status,value:value,message:message || ""}; }
    readonly property string keyA: WeatherLogic.weatherKey(WeatherLogic.weatherConfig(settingsA))
    readonly property string keyB: WeatherLogic.weatherKey(WeatherLogic.weatherConfig(settingsB))
    property QtObject forecast: QtObject {
        id: port
        property int serial: 0
        property var states: ({})
        signal stateChanged(string key, var state)
        function acquire(config) {
            const key = WeatherLogic.weatherKey(config);
            root.record("acquire",key);
            return {key:key, serial:++serial};
        }
        function release(handle) { root.record("release",handle.key); }
        function read(handle) { root.record("read",handle.key); return states[handle.key] || root.state("loading",null); }
        function refresh(handle) { root.record("refresh",handle.key); }
        function searchCities(query, token) { root.record("searchCities",query); return Promise.resolve([]); }
        function change(key, next) {
            const updated=Object.assign({},states); updated[key]=next; states=updated; stateChanged(key,next);
        }
    }
    property QtObject config: QtObject {
        readonly property var documents: ({layout:{widgets:root.placements,barHeight:40,clockLayout:"inline",clockSize:18,
                    clockFormat:"24h",clockDate:"day-month",showSeconds:false}})
        signal commandFinished(string requestId, var result)
        function save(name,value) { root.record("unexpected-save",name); return "fixture-denied"; }
    }
    property PopupManager popups: PopupManager {}
    property Plugins registry: Plugins { safeMode:true; services:root.services; onChanged: reconcile(root.placements) }
    property QtObject services: QtObject {
        readonly property bool preview: true
        readonly property bool safeMode: true
        readonly property var plugins: root.registry
        readonly property var config: root.config
        readonly property var weather: root.forecast
        readonly property var popups: root.popups
        property QtObject clock: QtObject {
            readonly property date date: new Date(2026,9,12,13,45,0)
        }
        function text(source,args) { return source; }
        function plural(count,one,other,args) { return count===1 ? one : other; }
    }
    Component.onCompleted: Theme.resolve({appearance:root.appearance, accent:"#869677", fontFamily:"Geist", reducedMotion:root.reduced})
    FloatingWindow {
        id: fixtureWindow
        visible: true
        implicitWidth: root.narrow ? 500 : 820
        implicitHeight: 420
        minimumSize: Qt.size(implicitWidth,implicitHeight)
        maximumSize: minimumSize
        color: Theme.tokens.surface
        Rectangle {
            id: canvas
            anchors.fill: parent
            color: Theme.tokens.surface
            LayoutMirroring.enabled: root.rtl
            LayoutMirroring.childrenInherit: true
            // The real bar slot creates the real PluginHost and resolves placement semantics.
            BarSlot { id: slotA; x:16; y:16; height:40; services:root.services; slot:"system"; outputId:"fixture-A" }
            BarSlot { id: slotB; x:16; y:66; height:40; services:root.services; slot:"telemetry"; outputId:"fixture-B" }
            BarSlot { id: clockBar; x:16; y:116; height:40; services:root.services; slot:"navigation"; outputId:"fixture-A" }
            PluginHost {
                id: setupHost
                x:320; y:116; width:implicitWidth; height:implicitHeight
                instanceId:"weather-setup"; moduleId:"pentad.weather"
                context: ({slot:"system",outputId:"fixture-A",compact:false,preview:true,presented:true,
                           placementZone:"right",placementSize:"icon"})
                settings:({}); registry:root.registry; services:root.services
            }
            // RightPanel.qml constructs this exact production host context; this fixture hosts it
            // without unrelated control-center services. Three menu placements share one controller.
            Column {
                x:16; y:176; width:root.narrow ? 180 : 300; spacing:8
                Repeater {
                    model:["icon","row","tile"]
                    delegate: PluginHost {
                        required property string modelData
                        instanceId:"clock-menu"; moduleId:"pentad.clock"; width:parent.width; height:implicitHeight
                        context: ({slot:"sidebar-right",outputId:"fixture-A",compact:false,preview:true,presented:true,
                                   placementZone:"right-menu",placementSize:modelData})
                        settings:({}); registry:root.registry; services:root.services
                        onActionRequested: action=>root.record("unexpected-clock-action",action)
                    }
                }
                // Accessible focus sentinel, not a styled widget; allows physical Tab tests.
                Item { id: sentinel; width:1; height:1; activeFocusOnTab:true }
            }
        }
    }
    // The startup benchmark uses the same backing QQuickWindow signal. Keep renderer
    // diagnostics out of the deterministic semantic trace; raw console logs retain them.
    Connections {
        target: canvas.Window.window
        function onFrameSwapped() {
            root.frameCount++;
            if (root.frameCount === 1)
                console.log("PENTAD_RESTYLE_RENDER first-frame graphicsApi="+canvas.GraphicsInfo.api);
        }
    }
    function findFace(item) {
        if (!item) return null;
        if (item.capsuleItem !== undefined && item.interactive !== undefined && item.detailText !== undefined) return item;
        for (const child of item.children || []) { const face=findFace(child); if (face) return face; }
        return null;
    }
    function walkClock(item,result) {
        if (!item) return;
        if (item.moduleId === "pentad.clock" && item.instanceId === "clock-menu" && item.view) result.push(item);
        for (const child of item.children || []) walkClock(child,result);
    }
    function faces() {
        const clocks=[]; walkClock(canvas,clocks);
        return {a:findFace(slotA.viewFor("pentad.weather")), b:findFace(slotB.viewFor("pentad.weather")),
            clock:clocks.map(host=>findFace(host.view))};
    }
    function rect(item, target) {
        if (!item) return null;
        const point=item.mapToItem(target,0,0);
        return {x:point.x,y:point.y,width:item.width,height:item.height,implicitWidth:item.implicitWidth,implicitHeight:item.implicitHeight};
    }
    function tree(item) {
        if (!item || !item.visible) return null;
        const entry={rect:rect(item,canvas),name:item.objectName,visible:item.visible,enabled:item.enabled,focus:item.activeFocus};
        if (item.text !== undefined) entry.text=String(item.text);
        if (item.baselineOffset !== undefined) entry.baseline=item.baselineOffset;
        if (item.elide !== undefined) entry.elide=item.elide;
        if (item.clip !== undefined) entry.clip=item.clip;
        if (item.font !== undefined) entry.font={family:item.font.family,pixelSize:item.font.pixelSize,weight:item.font.weight};
        entry.children=(item.children || []).map(child=>tree(child)).filter(child=>child!==null);
        return entry;
    }
    function faceSnapshot(face) {
        if (!face) return null;
        return {status:face.status,active:face.active,interactive:face.interactive,value:face.value,title:face.title,detail:face.detailText,
            menu:face.menu,size:face.size,accessibleName:face.Accessible.name,accessibleRole:face.Accessible.role,
            geometry:rect(face,canvas),capsule:rect(face.capsuleItem,canvas),tree:tree(face)};
    }
    function snapshot(name) {
        const f=faces();
        samples.push({name:name,weatherA:faceSnapshot(f.a),weatherB:faceSnapshot(f.b),clock:f.clock.map(faceSnapshot),
            setup:faceSnapshot(findFace(setupHost.view)),popupOpen:root.popups.childSurface!==null,popupCount:root.popups.children.length,barClock:rect(clockBar.viewFor("pentad.clock"),canvas),
            calls:root.calls.slice()});
    }
    function requestGrabFrame(grab) {
        if (!grab.window || !grab.window.visible) {
            check("capture-"+grab.name,false,"native target window disappeared while waiting for grab");
            finish();
            return false;
        }
        // QQuickWindow.update() and inherited QWindow.requestUpdate() are public slots.
        // request only the real window containing the target, while its capture is outstanding.
        grab.attempts++;
        grab.window.update();
        grab.window.requestUpdate();
        return true;
    }
    function disconnectGrabFrame(grab) {
        if (grab.window) grab.window.frameSwapped.disconnect(grab.onFrame);
    }
    function capture(name,item) {
        if (root.completed) return;
        const target=arguments.length>1 ? item : canvas;
        if (!outputPath || !target || !target.Window.window) {
            check("capture-"+name,false,"missing native target/path/window");return;
        }
        const grab={name:name,window:target.Window.window,attempts:0,startedAt:Date.now(),firstFrame:root.frameCount,framesDuring:0};
        grab.onFrame=function() { grab.framesDuring++; };
        grab.window.frameSwapped.connect(grab.onFrame);
        root.pendingGrabs=root.pendingGrabs.concat([grab]);
        capturePending++;
        const dpr=fixtureWindow.screen.devicePixelRatio;
        const targetSize=Qt.size(Math.round(target.width*dpr),Math.round(target.height*dpr));
        console.log("PENTAD_RESTYLE_RENDER grab-request "+JSON.stringify({name:name,
            width:target.width,height:target.height,dpr:dpr,targetWidth:targetSize.width,targetHeight:targetSize.height,
            visible:target.visible,windowVisible:grab.window.visible,
            graphicsApi:target.GraphicsInfo.api,frames:root.frameCount}));
        const saved=target.grabToImage(function(result) {
            if (root.completed) return;
            const wrote=result.saveToFile(root.outputPath+(name==="ready"?"":"."+name+".png"));
            console.log("PENTAD_RESTYLE_RENDER grab-callback "+JSON.stringify({name:name,saved:wrote,
                frames:root.frameCount,firstFrame:grab.firstFrame,targetFramesDuring:grab.framesDuring,updateRequests:grab.attempts}));
            root.disconnectGrabFrame(grab);
            root.check("capture-"+name,wrote);
            root.pendingGrabs=root.pendingGrabs.filter(entry=>entry.name!==name);
            root.capturePending--;
        },targetSize);
        if (!saved) {
            root.disconnectGrabFrame(grab);
            root.pendingGrabs=root.pendingGrabs.filter(entry=>entry.name!==name);
            root.capturePending--;check("capture-"+name,false,"grabToImage rejected");return;
        }
        requestGrabFrame(grab);
    }
    // This bounded, test-only frame pump changes no item or pixels. It supports both the
    // main placement canvas and the real popup surface; no compositor or service access.
    // Time/requests are diagnostics, not frame pacing or latency measurements.
    Timer {
        interval:100;repeat:true;running:root.capturePending>0&&!root.completed
        onTriggered:{
            for (const grab of root.pendingGrabs.slice()) {
                const elapsed=Date.now()-grab.startedAt;
                if (elapsed>=5000 || grab.attempts>=50) {
                    console.log("PENTAD_RESTYLE_RENDER grab-timeout "+JSON.stringify({name:grab.name,
                        elapsedMs:elapsed,updateRequests:grab.attempts,firstFrame:grab.firstFrame,frames:root.frameCount,targetFramesDuring:grab.framesDuring}));
                    root.check("capture-"+grab.name,false,"native grab callback did not complete after bounded frame requests");
                    root.finish();return;
                }
                if (!root.requestGrabFrame(grab)) return;
            }
        }
    }
    function sample(name) { snapshot(name);capture(name); }
    function changedState(status,value,msg) { port.change(keyA,root.state(status,value,msg)); }
    function finish() {
        if (completed) return;
        completed=true;
        console.log("PENTAD_RESTYLE_RENDER finish "+JSON.stringify({frames:root.frameCount,pending:root.capturePending}));
        root.check("native-window-frame-swapped",root.frameCount>0);
        root.check("all-native-grabs-finished",root.capturePending===0&&root.pendingGrabs.length===0);
        for (const grab of root.pendingGrabs) root.disconnectGrabFrame(grab);
        console.log("PENTAD_RESTYLE_TRACE "+JSON.stringify({appearance:appearance, rtl:rtl,narrow:narrow,reduced:reduced,
            observedMirroring:canvas.LayoutMirroring.enabled,dpr:fixtureWindow.screen.devicePixelRatio,
            fontFamily:Theme.geist.name,fontStatus:Theme.geist.status,checks:checks,samples:samples,calls:calls}));
        console.log("PENTAD_TEST "+JSON.stringify({status:checks.length>0&&checks.every(c=>c.passed)?"pass":"fail",checks:checks}));
        Qt.quit();
    }
    Timer {
        interval:100;repeat:true;running:!root.started&&!root.completed
        onTriggered:{
            if (!root.registry.catalog["pentad.weather"] || !root.registry.catalog["pentad.clock"]) return;
            root.registry.reconcile(root.placements);
            const f=root.faces();
            if (!f.a || !f.b || !root.findFace(setupHost.view) || f.clock.length!==3 || f.clock.some(face=>!face || !face.value)) return;
            root.started=true;
            port.change(root.keyB,root.state("ready",root.weatherValue(64)));
            root.changedState("ready",root.weatherValue(18));
        }
    }
    Timer {
        interval:550;repeat:true;running:root.started&&!root.completed
        onTriggered:{
            if(root.capturePending>0)return;
            const f=root.faces();
            if(!f.a || !f.b || f.clock.length!==3 || f.clock.some(face=>!face)){root.check("production-host-stays-loaded",false);root.finish();return;}
            switch(root.phase++){
            case 0:
                root.check("real-host-clock-static",f.clock.every(face=>!face.interactive&&face.menu&&face.value!==""));
                root.check("actual-builtin-bar-weather",f.a.interactive&&!f.a.menu&&f.a.value==="18°C"&&f.b.value==="64°F");
                const setup=root.findFace(setupHost.view);
                root.check("setup-icon-uses-existing-empty-reading",!!setup&&setup.size==="icon"&&setup.value===""&&setup.status==="ready");
                root.check("bar-clock-negative-control",!!clockBar.viewFor("pentad.clock"));
                root.check("theme-and-scale",Theme.config.appearance===root.appearance&&Theme.config.reducedMotion===root.reduced&&Math.abs(fixtureWindow.screen.devicePixelRatio-Number(Quickshell.env("PENTAD_GALLERY_SCALE")||"1"))<.01);
                root.sample("ready");break;
            case 1:root.changedState("loading",null);break;
            case 2:root.check("loading-value",f.a.value==="—°"&&f.b.value==="64°F");root.sample("loading");break;
            case 3:root.changedState("unavailable",null,"Weather is currently unavailable.");break;
            case 4:root.check("unavailable-status",f.a.faint&&f.a.status==="unavailable");root.sample("unavailable");break;
            case 5:root.changedState("error",null,"Could not read the forecast.");break;
            case 6:root.check("error-status",f.a.failed&&f.a.status==="error");root.sample("error");break;
            case 7:root.changedState("ready",root.weatherValue(18));break;
            case 8:
                f.a.forceActiveFocus(Qt.TabFocusReason);
                root.check("keyboard-focus-owner",f.a.activeFocus&&f.a.activeFocusOnTab);
                root.check("native-keyboard-cue-visible",f.a.capsuleItem.children[1].visible&&f.a.capsuleItem.children[1].border.width>0);
                root.sample("keyboard-focus");break;
            case 9:
                root.check("key-event-dispatched",root.input.keyClick(Qt.Key_Return,Qt.NoModifier,0));break;
            case 10:
                root.check("keyboard-opens-real-popover",f.a.active&&root.popups.childSurface!==null);
                root.sample("active");
                if(root.popups.childSurface)root.capture("forecast",root.popups.childSurface.surface);
                break;
            case 11:
                root.check("escape-event-dispatched",root.input.keyClick(Qt.Key_Escape,Qt.NoModifier,0));break;
            case 12:
                root.check("escape-closes-real-popover",!f.a.active&&root.popups.childSurface===null);
                root.check("keyboard-focus-restored",f.a.activeFocus);
                root.sample("restored");break;
            case 13:
                root.input.mouseMove(f.a,f.a.width/2,f.a.height/2,0,Qt.NoButton,Qt.NoModifier);break;
            case 14:
                root.check("native-hover-painted",Qt.colorEqual(f.a.capsuleItem.children[0].color,Theme.tokens.layerHover));
                root.sample("pointer-hover");break;
            case 15:
                root.check("pointer-press-dispatched",root.input.mousePress(f.a,f.a.width/2,f.a.height/2,Qt.LeftButton,Qt.NoModifier,0));break;
            case 16:
                root.check("press-does-not-open-before-tap",!f.a.active&&root.popups.childSurface===null);
                root.check("native-press-painted",Qt.colorEqual(f.a.capsuleItem.children[0].color,Theme.tokens.layerPressed));
                root.sample("pointer-pressed");break;
            case 17:
                root.check("pointer-release-dispatched",root.input.mouseRelease(f.a,f.a.width/2,f.a.height/2,Qt.LeftButton,Qt.NoModifier,0));break;
            case 18:
                root.check("pointer-opens-real-popover",f.a.active&&root.popups.childSurface!==null);
                root.sample("pointer-active");break;
            case 19:
                root.check("second-escape-dispatched",root.input.keyClick(Qt.Key_Escape,Qt.NoModifier,0));break;
            case 20:
                root.check("pointer-open-escape-closes",!f.a.active&&root.popups.childSurface===null);
                root.check("no-provider-mutations",!root.calls.some(call=>["refresh","searchCities","unexpected-save","unexpected-clock-action"].includes(call.op)));
                root.finish();break;
            }
        }
    }
    Timer {interval:25000;running:!root.completed;repeat:false;onTriggered:{root.check("fixture-watchdog",false);root.finish();}}
}
