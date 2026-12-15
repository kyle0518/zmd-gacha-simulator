/*
 * Original, locally drawn presentation layer. No DOM-derived draw outcomes,
 * imported models, bitmaps, clips, network requests or calls to Math.random.
 * The simulator remains the only owner of timing, rolls, persistence and skip.
 */
(() => {
    'use strict';
    const TAU = Math.PI * 2;
    const clamp = t => Math.max(0, Math.min(1, t));
    const smooth = t => (t = clamp(t), t * t * (3 - 2 * t));
    const out = t => 1 - (1 - clamp(t)) ** 3;
    const lerp = (a, b, k) => a + (b - a) * k;
    const {sin, cos, abs, floor, round} = Math;
    const colors = {4: '#7fb5ff', 5: '#ffd15b', 6: '#ff4725'};
    function seeded(seed) {
        return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    }
    function surface(w, h) {
        const canvas = document.createElement('canvas');
        canvas.width = round(w);
        canvas.height = round(h);
        return canvas;
    }
    function stops(gradient, list) {
        list.forEach((color, i) => typeof color === 'string'
            ? gradient.addColorStop(i / (list.length - 1), color) : gradient.addColorStop(...color));
        return gradient;
    }
    function vertical(c, y, h, ...list) {
        return stops(c.createLinearGradient(0, y, 0, y + h), list);
    }
    function lateral(c, x, w, ...list) {
        return stops(c.createLinearGradient(x, 0, x + w, 0), list);
    }
    function box(c, x, y, w, h, color, radius = 0) {
        c.fillStyle = color;
        if (!radius) c.fillRect(x, y, w, h);
        else {
            c.beginPath();
            c.roundRect(x, y, w, h, radius);
            c.fill();
        }
    }
    function shape(c, points, color, width = 0) {
        c.beginPath();
        c.moveTo(points[0], points[1]);
        for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
        if (width) {
            c.strokeStyle = color;
            c.lineWidth = width;
            c.stroke();
        } else {
            c.closePath();
            c.fillStyle = color;
            c.fill();
        }
    }
    function oval(c, x, y, rx, ry, color, width = 0) {
        c.beginPath();
        c.ellipse(x, y, rx, ry, 0, 0, TAU);
        if (width) {
            c.strokeStyle = color;
            c.lineWidth = width;
            c.stroke();
        } else {
            c.fillStyle = color;
            c.fill();
        }
    }
    // Animatable elliptical area lights without the cost of per-frame blur.
    function glow(c, x, y, rx, ry, color, opacity = 1) {
        c.save();
        c.translate(x, y);
        c.scale(rx, ry);
        c.globalAlpha *= clamp(opacity);
        const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
        g.addColorStop(0, color);
        g.addColorStop(0.35, color + '74');
        g.addColorStop(1, color + '00');
        box(c, -1, -1, 2, 2, g);
        c.restore();
    }
    function label(c, x, y, text, size = 11, color = '#f1eedb', font = 'monospace') {
        c.fillStyle = color;
        c.font = '700 ' + size + 'px ' + font;
        c.fillText(text, x, y);
    }
    let grain;
    function patina(c, x, y, w, h, opacity = .09, composite = 'overlay') {
        if (!grain) {
            grain = surface(256, 256);
            const g = grain.getContext('2d'), rng = seeded(9428);
            const img = g.createImageData(256, 256);
            for (let i = 0; i < img.data.length; i += 4) {
                const n = floor(255 * rng());
                img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
                img.data[i + 3] = 255;
            }
            g.putImageData(img, 0, 0);
        }
        c.save();
        c.globalAlpha *= opacity;
        c.globalCompositeOperation = composite;
        box(c, x, y, w, h, c.createPattern(grain, 'repeat'));
        c.restore();
    }

    // Work in design units. The center of the frame is retained on phones;
    // only decorative controls or scenery are cropped, never the handgrip.
    function frame(canvas, pixelBudget = 2550000) {
        const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
        const ratio = Math.min(devicePixelRatio || 1, Math.sqrt(pixelBudget / (w * h)));
        const width = round(w * ratio), height = round(h * ratio);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const c = canvas.getContext('2d', {alpha:false});
        if (!c || typeof c.roundRect !== 'function') return null;
        const scale = Math.min(h / 900, w / 590);
        return {c, width, height, w, h, ratio, scale,
            viewW:w/scale, viewH:h/scale, pixel:ratio*scale};
    }

    /* ────────── Cast-metal switchboard ────────── */

    function screw(c, x, y, s = 1) {
        c.save();
        c.translate(x,y); c.scale(s,s);
        oval(c, 0, 1, 7, 7, '#dee6dc91');
        oval(c, 0, 0, 7, 7, '#151b22');
        oval(c, 0, -.3, 4.8, 4.8, vertical(c, -5,10,'#778288','#232c33','#909797'));
        c.rotate((x + y) % 7);
        shape(c, [0,-3.4,0,3.4], '#080d14', 1.8);
        c.restore();
    }
    function plate(c, x, y, w, h, fill, scale = 1) {
        box(c,x-1,y-1,w+3,h+4,'#dfdcd598',9);
        box(c,x-2,y-3,w+4,h+5,'#111619',9);
        box(c,x,y,w,h,vertical(c,y,h,'#e6e9e2','#696e6a','#303839'),7);
        box(c,x+2,y+3,w-4,h-5,fill,6);
        for (const dx of [16,w-16]) {
            for (const dy of [16,h-16]) screw(c, x + dx, y + dy, scale);
        }
    }
    function barrel(c, x, y, w, d, yellow = false) {
        const shade = yellow
            ? ['#795708','#d2ac13','#ffe346','#ffed83','#ffda26','#ebc323','#c89b0c','#88700a','#735600']
            : ['#14181c','#535e63','#98a29d','#444e50','#202527','#171d20','#0c1215','#41484a','#161c20'];
        box(c,x,y-d/2,w,d,vertical(c,y-d/2,d,...shade), Math.min(6,w/4));
        oval(c,x+w-2,y,d/16,d/2,vertical(c,y-d/2,d,shade[3],shade[6],shade[8]));
        box(c,x+3,y-d*.31,w-7,1.3,'#ecf9e45c');
        box(c,x+1,y+d*.35,w-4,1.8,'#0c12181b');
    }
    function controlDesk(c) {
        const r = seeded(71);
        box(c,-2600,-1400,5200,2800,lateral(c,-950,2300,'#07101c','#283b4a','#494d4d','#9ba09a','#41474a'));
        // Outer chassis, separate silver service doors, inset lamp panel.
        for (let y=-915;y<1030;y+=275) {
            plate(c, 724, y, 500, 266, vertical(c,y,266,'#6a6d6a','#8c908e','#495456'));
            for(let i=0;i<6;i++) box(c,762,y+54+i*17,192,10,'#121d22',3);
        }
        plate(c, -202,-710, 914,350, '#424b50');
        for (let i = 0; i < 24; i++) {
            box(c,-166 + i*35,-485,29,97,vertical(c,-485,97,'#0b131a','#242f31','#12191e'),4);
            box(c,-161 + i*35,-475,19,6,i%7===0?'#fbe453':'#6c7676');
        }
        plate(c, -204, -350, 440, 234, vertical(c,-350,234,'#adb0a8','#888c87','#86847d'));
        box(c,-166,-321,369,178,'#979d96',89);
        box(c,-164,-318,365,173,'#6c6d67',86);
        box(c,-159,-314,355,164,'#9a9e95',83);
        box(c,-150,-305,337,145,'#666962',77);
        box(c,-148,-302,333,139,'#8e948c',72);
        plate(c, 247,-350,464,234,vertical(c,-350,234,'#898f8b','#b7b7ac','#83898a'));
        for (let i=0;i<6;i++) {
            const x = 260+i*66;
            box(c,x,-335,64,133,'#2d3131',5);
            box(c,x+2,-333,60,130,vertical(c,-337,142,'#7f8582','#aab0a7','#686f6c'),3);
            screw(c,x+8,-321,.57); screw(c,x+55,-212,.57);
            box(c,x+12,-309,41,80,'#161e24',9);
            box(c,x+15,-297,36,53,vertical(c,-290,46,'#677071','#111c22','#11181f'),6);
            barrel(c,x+7,-270,54,32);
            box(c,x+24,-275,20,6,i===4?'#827537':'#ffea6f',2);
            glow(c,x+34,-272,24,16,'#ffe540',i===4?.08:.27);
        }
        box(c,508,-173,121,37,'#e9e9cb',20);
        box(c,507,-177,121,39,'#151e21',20);
        box(c,510,-173,114,32,'#576264',17);
        box(c,533,-168,82,21,'#050b11',13);
        oval(c,600,-157,11,11,'#747e75');
        screw(c,600,-157);
        oval(c,475,-157,9,9,'#fff6ac');
        glow(c,475,-157,32,32,'#fff6ac',.4);
        plate(c, 247,-104,464,164,vertical(c,-110,180,'#969b98','#b0b2ad','#828783'));
        box(c,284,-63,107,21,'#495154',2);
        label(c,292,-48,'R-40 / BUS',14);
        shape(c,[281,3,470,3,490,-17,695,-17],'#636d6b',1.5);
        for (let i = 0; i < 15; i++) box(c,525+10*i,5,6,11,'#eceee039');
        plate(c,247,70,464,225,vertical(c,70,225,'#aaaea7','#898e8a','#747c7d'));
        for (let i = 0; i < 3; i++) {
            const y=110+i*44;
            box(c,280,y,73,19,'#e3e7dc',3);
            box(c,280,y-3,73,19,'#1c282b',3);
            box(c,283,y+5,66,7,'#596361',1);
        }
        label(c,402,200,'P–03',84,'#e9f2e733','sans-serif');
        label(c,406,220,'ORBITAL FREIGHT / AUXILIARY',12,'#e9f2e773');
        plate(c,247,305,463,437,'#717973');
        for (let i=0;i<8;i++) {
            box(c,280,343+i*26,350,18,'#131c22',4);
            box(c,282,344+i*26,345,8,'#475154',4);
        }
        plate(c,-202,323,437,413,'#434b4e');
        for (let i=0;i<12;i++) {
            box(c,-170,365+i*21,341,11,'#141f27',2);
            box(c,-170,376+i*21,341,1,'#76807c');
        }
        // Exposed wiring and honey-coloured translucent protection window.
        box(c,-518,-700,300,1580,'#22211d',10);
        for (let j=0;j<8;j++) {
            const x=-485+j*34;
            box(c,x,-680,27,1470,lateral(c,x,27,'#262518','#8e824a','#b9a562','#504d38','#242521'),9);
            for(let i=0;i<9;i++) box(c,x-3,i*119-556+r()*20,33,18,'#292b29',2);
        }
        for (let i=0; i<9; i++) {
            const y=-510+i*132;
            box(c,-508,y,282,105,'#272b29',3);
            box(c,-503,y+5,265,92,vertical(c,y,95,'#837348','#555135','#353324'),6);
            for (let j=0;j<3;j++) {
                box(c,-487+91*j,y+19,46,58,'#1a191d');
                for(let n=0;n<6;n++) box(c,-484+91*j,y+24+n*8,39,5,'#9b924f');
            }
            screw(c,-250,y+14); screw(c,-250,y+84);
        }
        box(c,-515,-420,279,1120,vertical(c,-350,840,'#ffe3611f','#f8d96880','#ffde4f4e','#f0a7271e'));
        shape(c,[-427,357,-360,-319,-299,-314,-362,360], '#fffacb28');
        shape(c,[-365,375,-294,-319,-283,-316,-350,387], '#fffacb3e');
        // Left hand operation deck, stepped edge light and rows of controls.
        const lip = [-258,-1000,-258,-229,-282,-174,-286,-84,-438,40,-461,90,-461,1037];
        shape(c,[-2530,-1000,...lip,-2530,1037],lateral(c,-1010,814,'#111a28','#1d3347','#243947','#21292c'));
        for (const [weight,col] of [[53,'#11171e'],[44,'#707574'],[41,'#2b3233'],[27,'#141c25'],[13,'#f4dd70'],[6,'#fffee6']]) {
            shape(c,lip,col,weight);
        }
        const bulb = [-291,-93,-302,-68,-428,38,-450,76];
        shape(c,bulb,'#ffffda',4);
        glow(c,-365,-15,234,203,'#fff281',.26);
        plate(c,-949,-372,521,244,vertical(c,-372,244,'#162433','#25384a','#101923'));
        box(c,-904,-335,344,168,'#060e19',12);
        for(let i=0;i<13;i++) {
            let left=-884;
            for(let j=0;j<8;j++) {
                const w = r()*41+8;
                box(c,left,-316+i*11,w,3.5,r()<.33?'#ac985d':'#4b6374');
                left+=w+7;
            }
        }
        box(c,-548,-332,75,157,'#17232b',3);
        for(let i=0;i<7;i++) box(c,-540,-314+i*16,59,13,i>4?'#60502a':'#c4a345');
        plate(c,-955,-117,434,765,lateral(c,-960,450,'#142638','#30475b','#172b40'));
        for(let j=0;j<6;j++) for(let i=0;i<6;i++) {
            const x=-890+j*54, y=-55+i*43;
            oval(c,x,y,15,15,'#50606b');
            oval(c,x,y-2,14,14,'#091626');
            oval(c,x-3,y-4,10,10,vertical(c,y-15,23,'#516579','#1a3143','#0c1b2a'));
        }
        for(let j=0;j<6;j++) {
            const x=-884+j*60;
            box(c,x,217,18,220,'#091421',7);
            barrel(c,x-12,259+r()*110,42,24);
            oval(c,x+7,199,6,6,j%3===1?'#ffe67b':'#8296a1');
        }
        plate(c, -204,-105,440,414,vertical(c,-105,414,'#6e736d','#474c49','#252c30'));
        box(c,-168,-73,372,342,'#11191d',28);
        box(c,-133,-46,296,292,vertical(c,-42,292,'#282e30','#11191c','#333c3f'),15);
        for(let i=0;i<28;i++) box(c,-130+10*i,115,5,121,'#09151b');
        for(let j=0;j<2;j++) {
            const x=j?160:-149;
            box(c,x-8,-319,36,582,'#11191e',16);
            box(c,x-5,-311,29,568,lateral(c,x-5,29,'#23282a','#70716a','#292d30','#080e12'),12);
            for(let i=0;i<8;i++) {
                box(c,x-7,-261+i*58,33,11,'#151f22');
                box(c,x-7,-259+i*58,33,2,'#939789');
            }
        }
        for(let i=0;i<2;i++) {
            const y=i ? 256 : -99;
            barrel(c,-105,y,240,18);
            barrel(c,-32,y,22,22,true);
        }
        // Shaft, differentially machined flanges, central armored drum.
        barrel(c,-205,88,444,107);
        for (let i=0; i<10; i++) barrel(c,-192+i*44,88,10,113);
        barrel(c,-147,88,325,212);
        barrel(c,-82,88,232,292);
        barrel(c,-75,88,214,302);
        box(c,-67,-45,198,274,vertical(c,-45,274,'#4e5851','#343d39','#232f30','#162428','#111b20','#1d2727'),10);
        box(c,-61,-39,186,23,vertical(c,-38,24,'#545d54','#2e3938'),3);
        box(c,-67,139,195,6,'#131a1d66');
        box(c,-64,148,192,1,'#94a69835');
        box(c,61,-37,49,254,vertical(c,-36,253,'#a4a69b','#687675','#444f4f','#151e22','#121a1d'),4);
        for (let y=-10; y<193; y+=82) {
            box(c,70,y,31,44,'#252e30',3);
            box(c,73,y+4,24,29,vertical(c,y,40,'#556164','#101a1e'),2);
        }
        label(c,-36,42,'M–04',25,'#abb9ad90');
        label(c,-32,63,'LATCH',13,'#adbdb5bd');
        for(let i=0;i<15;i++) box(c,-33+i*5,157,r()*4,14,'#d2d2c67c');
        screw(c,-48,-24); screw(c,-48,199); screw(c,120,199);
        for(let i=0;i<1650;i++) {
            const x=r()*1790-897, y=r()*975-490;
            shape(c,[x,y,x+r()*10-1,y+3*r()-1.5],r()<.53?'#f6f0df20':'#04060624', r()+.3);
        }
        glow(c,-605,121,490,860,'#2e699d',.27);
        glow(c,-311,67,282,380,'#fff081',.32);
        // Grazing light along the machined edge, including the reflection
        // in the inspection window rather than a thick emissive outline.
        c.save();
        c.globalCompositeOperation='screen';
        glow(c,-670,120,426,463,'#3b8bd8',.29);
        glow(c,-338,22,142,452,'#ffde73',.36);
        shape(c,lip,'#fffde8b9',4.5);
        shape(c,[-444,462,-397,37,-282,-76,-258,-170],'#fffbcf4d',2);
        c.restore();
        box(c,-2200,-1100,4400,2200,vertical(c,-510,1110,'#0309128c','#09182524','#191f1e07','#030b10a1'));
        patina(c,-1350,-900,2700,1800,.145);
    }

    const panelTilt = .161;
    function projectDesk(c, f) {
        c.translate(f.width * (f.w > f.h ? .53 : .48), f.height * .53);
        c.scale(f.pixel, f.pixel);
        c.rotate(panelTilt);
        c.transform(1,0,-.064,1,0,0);
    }
    function socket(c,x,y,angle) {
        c.save();
        c.translate(x,y); c.rotate(angle);
        for(const [rad,fill] of [[39,'#080f15'],[34,'#686f69'],[30,'#292f2b'],[26,'#101b20'],[19,'#575c55'],[14,'#1f292a']]) {
            oval(c,0,0,rad,rad,fill);
        }
        screw(c,0,0,1.4);
        c.restore();
    }
    function handwheel(c, x, y, travel) {
        // Foreshortening of the crank and piston. The grip stays horizontal
        // in panel coordinates while its bearing travels through a 3D arc.
        const swing = sin(travel * Math.PI);
        const width = 260 + 25*swing;
        const arm = -147-22*swing;
        c.save();
        const s = 20 + 52*swing;
        glow(c,x+5,y+s,230,100,'#000608',.87);
        shape(c,[arm+4,89,arm+14,y+23,x+162,y+40,x+164,y+85,arm+53,y+72,arm+53,89], '#0407106b');
        for (let j=0;j<2;j++) {
            const ax=arm+j*54, dy=78-y;
            const shaft=lateral(c,ax-13,38,'#111a20','#4e5653','#9a9f90','#3c4441','#1b2429','#0d1417');
            const verticalSpan=Math.abs(dy);
            box(c,ax-13,Math.min(y,78)-18,39,verticalSpan+36,shaft,10);
            box(c,ax-7,Math.min(y,78)+19,19,Math.max(0,verticalSpan-38),'#16232a',4);
            if (verticalSpan>62) {
                const slotY = lerp(78,y,.79);
                barrel(c,ax-20,slotY,56,26);
                barrel(c,ax-12,slotY,34,28,true);
            }
            socket(c,ax+3,78,travel*2);
        }
        barrel(c,arm-48,y,144,74);
        for(let j=0;j<7;j++) barrel(c,arm+9+j*8,y,6,80);
        socket(c,arm-31,y,travel * Math.PI);
        const start = x-width/2;
        barrel(c,start-29,y,width+49,63);
        barrel(c,start-16,y,22,95);
        barrel(c,start-2,y,width+3,91,true);
        barrel(c,start+width-7,y,18,94,true);
        oval(c,start+width+7,y,6,42,'#bc8a14');
        for(let j=0;j<35;j++) box(c,start+14+j*(width-30)/35,y-36,.8,73,'#743d0234');
        shape(c,[start+5,y-26,start+width-9,y-26],'#fffddba3',1.4);
        box(c,start+4,y+26,width-17,9,'#a0710038');
        for(const dx of [6,width-13]) box(c,start+dx,y-43,2,86,'#876716ba');
        glow(c,start+width*(.24+travel*.47),y-17,83,8,'#fffcd4',.66);
        glow(c,start-8,y-23,18,11,'#f3f6ff',.37);
        c.restore();
    }
    function contactBurst(c, t, color) {
        c.save();
        c.globalCompositeOperation='lighter';
        const rng=seeded(5162);
        glow(c,-242,52,218,644,color,.67*t);
        glow(c,-245,79,1458,26,color,.59*t);
        glow(c,-248,74,568,400,'#ffe36c',.44*t*t);
        flare(c,-241,75,106*t+1,'#fbb03b');
        for(let i=0; i<6; i++) {
            const phase=smooth((t-.04*i)*1.42);
            if(!phase) continue;
            glow(c,294+i*66,-271,51,29,color,phase*.47);
            box(c,284+i*66,-275,20,6,'rgba(255,249,211,'+phase+')',2);
        }
        for (let i=0;i<93;i++) {
            const p=clamp(t*1.41-rng()*.43), theta=rng()*TAU;
            const d=30+rng()*730*p;
            const x=-217-70*rng(), y=74+rng()*384-192;
            c.globalAlpha=p*.82;
            const u=cos(theta), v=sin(theta), length=2+rng()*69*p;
            shape(c,[x+u*d,y+v*d,x+u*(d+length),y+v*(d+length)],i%4?'#ffdb72':color,rng()*2+.28);
        }
        c.restore();
    }
    function mountSwitch(overlay, lever, latchTime) {
        const canvas = overlay.querySelector('canvas');
        let f = frame(canvas);
        if (!f) return null;
        let still, progress = 0, spark = 0, hue=colors[4], raf = 0;
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        function redrawBase() {
            f = frame(canvas);
            still=surface(f.width,f.height);
            const b=still.getContext('2d');
            b.save(); projectDesk(b,f);
            controlDesk(b);
            b.restore();
            const falloff = b.createRadialGradient(f.width*.55,f.height*.37,0,f.width*.55,f.height*.37,Math.hypot(f.width,f.height)*.62);
            box(b,0,0,f.width,f.height,stops(falloff,['#080f1600',[.55,'#090f1550'],'#02070dd4']));
        }
        function draw() {
            const {c,width,height,ratio,pixel}=f;
            const impulse = sin(spark*Math.PI);
            const zoom=1+.017*progress+.023*spark+.036*impulse;
            c.save();
            c.translate(width*.5+width*.004*impulse,height*.5+height*.018*impulse*sin(spark*11));
            c.rotate(.007*impulse);
            c.scale(zoom,zoom);
            c.translate(-width*.5,-height*.5);
            c.drawImage(still,0,0);
            projectDesk(c,f);
            const x=49-24*sin(progress*Math.PI), y=-246 + progress*484;
            const transform=c.getTransform();
            lever.style.left=(transform.a*x + transform.c*y + transform.e)/ratio+'px';
            lever.style.top=(transform.b*x + transform.d*y + transform.f)/ratio+'px';
            lever.style.width=(326+24*sin(progress*Math.PI))*pixel/ratio+'px';
            lever.style.height=Math.max(56,102*pixel/ratio)+'px';
            if(progress>.25) {
                const intensity = smooth((progress-.25)/.5);
                c.save();
                c.globalAlpha=intensity;
                glow(c,-135,71,212,435,hue,.72);
                box(c,-185,-104,9,380,hue,4);
                box(c,66,123,35,4,hue);
                c.restore();
            }
            handwheel(c,x,y,progress);
            if (spark>0) contactBurst(c,spark,hue);
            c.restore();
        }
        function set(target, star, animate = false) {
            cancelAnimationFrame(raf);
            hue = colors[star];
            if (!animate || reduced) {
                progress=target;
                spark=0;
                draw();
                return;
            }
            const start=performance.now(), from=progress;
            const firing = target===1;
            const duration=firing?latchTime:260;
            function tick(now) {
                const t=clamp((now-start)/duration);
                progress=lerp(from,target,firing?smooth(t/.61):out(t));
                spark=firing?smooth((t-.27)/.72):0;
                draw();
                if(t<1) raf=requestAnimationFrame(tick);
            }
            raf=requestAnimationFrame(tick);
        }
        function resize() {
            if (canvas.clientWidth && canvas.clientHeight) {
                redrawBase();
                draw();
            }
        }
        overlay.classList.add('rendered');
        redrawBase(); draw();
        window.addEventListener('resize',resize);
        return {set, get travel() { return f.scale*484; }, stop() {
            cancelAnimationFrame(raf);
            window.removeEventListener('resize',resize);
            overlay.classList.remove('rendered');
            for(const key of ['left','top','width','height']) lever.style[key]='';
            still=null;
            canvas.width=canvas.height=1;
        }};
    }

    /* ────────── Atmospheric textures ────────── */

    // Periodic multiscale noise is sampled once. It takes the place of video
    // or a texture download; movement comes from the camera and each layer.
    let sky;
    function atmosphere() {
        if (sky) return sky;
        const rng=seeded(0x185cd);
        const noise = new Float32Array(256 * 256);
        for(let i=0;i<noise.length;i++) noise[i]=rng();
        function sample(x,y) {
            const ix=floor(x), iy=floor(y), i=ix&255,j=(ix+1)&255, a=(iy&255)*256,b=((iy+1)&255)*256;
            const u=x-ix,v=y-iy, m=u*u*(3-2*u),n=v*v*(3-2*v);
            return lerp(lerp(noise[a+i],noise[a+j],m),lerp(noise[b+i],noise[b+j],m),n);
        }
        const W = 512,H = 352;
        const h = new Float32Array(W*H);
        for(let y=0;y<H;y++) for (let x=0;x<W;x++) {
            let a=x*.0135+1.1*sample(x*.0105+3,y*.0146), b=y*.0175+.65*sample(x*.018+31,y*.0146);
            let f=0;
            for(let i=0,amp=.42;i<7;i++,amp*=.58) {
                f+=amp*sample(a,b);
                const r=a*1.88-b*.78, s=a*.78+b*1.88;
                a=r+241; b=s+231;
            }
            h[y*W+x]=f;
        }
        function texture(type) {
            const layer=surface(W,H);
            const c=layer.getContext('2d');
            const img=c.createImageData(W,H), rgba=img.data;
            for(let i=0;i<h.length;i++) {
                const value=h[i], shade=(h[i+W]||value)-(h[i-W]||value) + (h[i-1]||value)-(h[i+1]||value);
                const lum = smooth((value-.31)*2.7)*133 + 99 + shade*375;
                const px=i*4;
                if(type==='land') {
                    const l=24+(value**2)*167+shade*340;
                    const water=smooth((.48-value)*26);
                    rgba[px]=l*.88+8-14*water; rgba[px+1]=l+10+16*water; rgba[px+2]=l*.85+12+19*water;
                    rgba[px+3]=255;
                } else {
                    rgba[px]=lum+4;
                    rgba[px+1]=lum+6;
                    rgba[px+2]=lum*.91+18;
                    rgba[px+3]=255*smooth((value-.414)*5.35);
                }
            }
            c.putImageData(img,0,0);
            return layer;
        }
        sky={cloud:texture('cloud'),terrain:texture('land')};
        return sky;
    }
    function drawBank(c, img, w, h, angle, dx, dy, opacity=1) {
        c.save();
        c.globalAlpha*=opacity;
        c.translate(dx,dy); c.rotate(angle);
        c.drawImage(img,-w/2,-h/2,w,h);
        c.restore();
    }

    /* ────────── Release, pursuit, reverse angle, touchdown ────────── */

    function station(c) {
        const rng=seeded(78);
        c.save();
        c.rotate(.127);
        box(c,-252,-765,228,1270,lateral(c,-252,228,'#070b11','#364757','#0c151f','#667484','#101a25'));
        for(let j=0;j<2;j++) {
            for(let y=-684;y<432;y+=148) {
                const x=j*143-205;
                shape(c,[x,y,x+122,y+93,x,y+141,x,y],'#192733',19);
                shape(c,[x,y-3,x+123,y+90,x,y+138],'#a1b2c3',3);
                box(c,x+4,y,11,149,'#050d1b');
            }
        }
        for(let i=0;i<19;i++) {
            const x=-258+i*13;
            const top=-795, h=1130+rng()*204;
            box(c,x,top,12,h,lateral(c,x,12,'#758698','#142230','#070b13','#202834'));
            for(let j=0;j<14;j++) {
                const y=top+j*92;
                if (y>h+top-50) break;
                box(c,x-2,y,15,16,'#242c38');
                box(c,x-2,y+16,15,3,'#768290');
            }
        }
        for (let i=0;i<6;i++) {
            const x=-255+i*44, y=228+rng()*158;
            box(c,x,y,37,116,lateral(c,x,37,'#989faa','#26323c','#11202f','#43515b'));
            box(c,x-3,y+85,43,32,'#131622');
            box(c,x-3,y+85,43,6,'#364552');
            box(c,x-2,y+111,41,5,'#b1cfed');
        }
        for(let i=0;i<5;i++) {
            const x=-69+13*i,y=-686+i*196;
            box(c,x,y,93,178,lateral(c,x,93,'#233449','#a9b5c3','#566675','#0b131e'));
            box(c,x+11,y+13,95,159,'#141c28');
            box(c,x+35,y+15,63,64,'#292c33',4);
            for(let k=0;k<9;k++) box(c,x+49,y+20+6*k,38,3,'#091421');
            box(c,x+103,y+5,13,159,lateral(c,x+103,13,'#dbe1ed','#566679','#b3bec4'));
            box(c,x+28,y+89,111,13,vertical(c,y+89,13,'#dadce9','#526273','#2b3948'));
            box(c,x+25,y+131,114,9,vertical(c,y+131,9,'#728eab','#27323f','#111723'));
            box(c,x+117,y+90,7,6,'#ffab6a');
            glow(c,x+120,y+94,43,20,'#ff9023',.6);
            box(c,x+119,y+131,11,5,'#d1e8fa');
        }
        for(let i=0;i<230;i++) {
            const x=-230+rng()*244, y=-663+rng()*1020;
            box(c,x,y,rng()*45+1,2+rng()*11,i%3===0?'#758494':'#121f2a');
            if (i%7===0) box(c,x,y+6,5,3,'#faf1d4');
        }
        c.restore();
    }
    function orbitalSky(c,w,h,air) {
        const rng = seeded(372);
        box(c,-w,-h,2*w,2*h,vertical(c,-h/2,h,'#03050e','#10121f','#354056'));
        for(let i=0;i<1500;i++) {
            const x=(rng()-.5)*w*1.5, y=(rng()-.5)*h*1.5, s=1.95*rng()**6+.33;
            c.globalAlpha=.17+rng()*.68;
            oval(c,x,y,s,s,'#dbe2ff');
            if (s > 1.85) glow(c,x,y,7,7,'#7989b6',.6);
        }
        c.globalAlpha=1;
        glow(c,-w*.19,60,700,385,'#766696',.19);
        c.save();
        c.rotate(-.41);
        const R=Math.max(2000,w*1.92), center=R+45;
        const planet = c.createRadialGradient(0,center,R-h*.97,0,center,R+105);
        stops(planet,[[0,'#121d33'],[.68,'#26425c'],[.855,'#659abd'],[.888,'#beedff'],[.893,'#dfefff'],[.898,'#7ca1d7'],[.915,'#5273ad8c'],[.966,'#59477623'],[1,'#71598d00']]);
        box(c,-R, -80,2*R,h*1.6,planet);
        c.save();
        c.beginPath();
        c.arc(0,center,R-11,0,TAU);
        c.clip();
        c.globalCompositeOperation='screen';
        drawBank(c,air.cloud,w*2,900,.07,68,352,.44);
        drawBank(c,air.cloud,w*1.6,460,-.12,142,230,.42);
        c.restore();
        for(let i=0;i<600;i++) {
            const x=rng()*w-w/2;
            const y=center-Math.sqrt(R*R-x*x);
            const len=(30+82*abs(sin(x*.006)))*(1+rng()*.8);
            c.save(); c.translate(x,y); c.rotate(x/R);
            c.globalAlpha=.008+rng()*.04;
            box(c,-5,-len,8,len,vertical(c,-len,len,'#ca76ff00','#c087f2','#ade4fd'));
            c.restore();
        }
        glow(c,w*.25,77,560,44,'#74a3f1',.28);
        c.restore();
    }

    function flare(c,x,y,size,color) {
        c.save();
        c.globalCompositeOperation='lighter';
        glow(c,x,y,size*3.6,size*.18,color,.45);
        glow(c,x,y,size*1.3,size,color,.32);
        glow(c,x,y,size*.4,size*.42,'#fff1aa',.82);
        glow(c,x,y,size*.2,size*.2,'#fffbec');
        c.restore();
    }
    function orbitalShot(c,t,w,h,still,formation,gantry) {
        const sway=out(t);
        c.save();
        c.translate(0,-23*t);
        c.scale(1.02+.036*t,1.02+.036*t);
        c.rotate(-.038*t);
        c.drawImage(still,-w*.62,-h*.62,w*1.24,h*1.24);
        c.restore();
        const dockX = -w*(.19+.092*sway);
        c.save();
        c.translate(dockX, 25+110*t);
        c.scale(1.16-.23*t,1.16-.23*t);
        c.drawImage(gantry,-380,-825);
        c.restore();
        for (let i=0; i<formation.length; i++) {
            const v = clamp((t-.068*i)*1.72);
            if(!v) continue;
            const row = i%3;
            const sx = dockX+76, sy = (row-1)*182-56+85*t;
            const x = sx + (w*.86+130)*(v*v*.37 + v*.63);
            const y = sy - 60*v + 255*v*v + i*7;
            const f = (1-v*.76) * (i===0?.32:.21);
            if(v<.3) flare(c,sx,sy,(1-v/.3)*104,'#a4d7ff');
            c.save();
            c.translate(x,y);
            c.rotate(.08+v*.68);
            c.scale(f,f);
            barrel(c,-58,0,143,78);
            barrel(c,-69,0,41,91);
            barrel(c,37,0,23,81);
            box(c,-5,-28,18,12,'#f3f3ec');
            glow(c,-88,0,82,45,'#9dbde9',.87);
            c.restore();
            if (v>.22) {
                c.save();
                c.translate(x,y);
                c.rotate(.08+v*.68);
                glow(c,-20,0,73,7,'#abcaf3',.44);
                c.restore();
            }
        }
        glow(c,dockX-64,-221,815,881,'#031229',.29);
    }

    // Small, reusable capsule sprites. Narrow metallic ribs and the end cap
    // are drawn separately from the particle wake to keep the jet light soft.
    function octagon(c,x,y,r,a) {
        const poly=[];
        for (let j=0; j<8; j++) {
            const angle = a+TAU*j/8;
            poly.push(x+cos(angle)*r,y+sin(angle)*r);
        }
        return poly;
    }
    function capsule(c,size,spin,accent,tilt) {
        c.save();
        c.scale(size,size);
        const phase = .392699+spin;
        const front=octagon(c,0,0,85,phase), rear=octagon(c,tilt*97,0,72,phase);
        shape(c,rear,'#283243');
        for (let i=0;i<8;i++) {
            const a=i*2,b=(a+2)%16;
            if(front[a]+front[b]<0) continue;
            const l=clamp(-sin(phase+(i+.5)*TAU/8)*.7+.49);
            const tint=round(24+90*l);
            shape(c,[front[a],front[a+1],front[b],front[b+1],rear[b],rear[b+1],rear[a],rear[a+1]],
                'rgb('+tint+','+(tint+4)+','+(tint+12)+')');
            shape(c,[front[a],front[a+1],rear[a],rear[a+1]],'#d8e6edba',3);
            shape(c,[lerp(front[a],rear[a],.65),lerp(front[a+1],rear[a+1],.65),
                lerp(front[b],rear[b],.65),lerp(front[b+1],rear[b+1],.65)],'#172634',9);
        }
        shape(c,front,vertical(c,-80,160,'#b3b5ad','#354047','#1a2229','#667078'));
        shape(c,octagon(c,0,0,77,phase),'#263041');
        shape(c,octagon(c,0,0,68,phase),'#131f2c');
        for (let i=0; i<8; i++) {
            c.save();
            c.rotate(spin+i*TAU/8);
            box(c,-27,-83,54,19,vertical(c,-83,19,'#a9b4b6','#36353c','#566068','#282930'),2);
            box(c,-14,-81,28,6,i%2?'#acb4b6':accent);
            if(i%2) {
                box(c,-14,-65,28,17,'#414654');
                box(c,-7,-60,14,9,'#1b2028');
            }
            c.restore();
        }
        for (let j=0;j<4;j++) {
            const a=spin+j*TAU/4;
            const x=cos(a)*42,y=sin(a)*42;
            oval(c,x,y,24,24,'#717880');
            oval(c,x,y,20,20,'#121723');
            oval(c,x,y,14,14,accent);
            oval(c,x,y,9,9,'#fffde3');
            glow(c,x,y,31,31,accent,.67);
        }
        c.restore();
    }
    function wake(c,length,r,accent,alpha) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.globalAlpha *= alpha;
        const beam = lateral(c,-length,length,accent+'00',accent+'2f',accent+'83','#fae0a7b4');
        shape(c,[-length,-r*.93,0,-r*.22,0,r*.23,-length,r*.82],beam);
        const core = lateral(c,-length*.65,length*.65,accent+'00',accent+'4a','#ffeabcaa');
        shape(c,[-length*.65,-r*.2,0,-r*.13,0,r*.13,-length*.65,r*.2],core);
        glow(c,-length*.24,0,length*.51,r*.97,accent,.35);
        glow(c,-7,0,r*.77,r*.53,'#fff6bb',.67);
        c.restore();
    }
    // A moving shock front, not a glow stamped on the centre of the craft.
    // Its leading lip is bright; the lee side tears into narrow filaments.
    function shockFront(c,r,t,color) {
        const warm=color===colors[6], a=warm?'#ff712c':color;
        c.save();
        c.globalCompositeOperation='lighter';
        const pulse=.83+.12*sin(26*t)+.05*sin(57*t);
        c.globalAlpha=(warm?.87:.57)*pulse;
        c.scale(r,r);
        glow(c,-.35,0,2.3,1.74,a,.33);
        for(const sign of [-1,1]) {
            c.save();
            c.scale(1,sign);
            const q=1.11+.037*sin(t*23+sign*4);
            const band=vertical(c,0,1.6,a+'00',a+'14',a+'51',a+'00');
            c.beginPath();
            c.moveTo(1.48,0);
            c.bezierCurveTo(1.41,q, .27,1.44, -2.34,1.83);
            c.bezierCurveTo(-1.11,1.20, .99,1.01, 1.12,0);
            c.fillStyle=band; c.fill();
            const plume=lateral(c,-4.4,6.1,a+'00',a+'3f',a+'cc','#fff8c3');
            for(let j=0;j<5;j++) {
                const f=(j+t*4.5)%5/5;
                c.beginPath(); c.moveTo(1.30+f*.19,0);
                c.bezierCurveTo(1.29+f*.16,q*.85,.65,1.04+f*.42,-2.30-f*2,1.13+f*.89);
                c.globalAlpha=(1-f)*.63;
                c.strokeStyle=plume;
                c.lineWidth=.016+.044*f;
                c.stroke();
            }
            c.restore();
        }
        glow(c,1.20,.05,.37,1.13,'#ffdead',.89);
        glow(c,-1.88,0,3,.79,'#ffe1b2',.30);
        glow(c,-.40,-.92,.89,.19,a,.62);
        c.restore();
    }
    function reentryPod(c,x,y,r,angle,t,spin,color,lead) {
        c.save();
        c.translate(x,y);
        c.rotate(angle);
        const s=r/85, length = r*(lead?12:8);
        const wobble = 1 + .07*sin(74*t+spin*11);
        glow(c,0,0,r*2.1,r*1.9,color,.55);
        glow(c,r*.5,0,r*1.18,r*1.09,'#fed48e',.83);
        capsule(c,s,spin,color,.45+.24*sin(t*9.8));
        wake(c,length,r*wobble,color,.59);
        const rng=seeded(673);
        for(let i=0;i<4;i++) {
            const a=spin+i*TAU/4;
            const dx=cos(a)*r*.49, dy=sin(a)*r*.49;
            c.save();
            c.translate(dx,dy); c.rotate(.019*sin(a*4));
            wake(c,length*.81,r*.32,color,.83);
            oval(c,0,0,r*.112,r*.112,'#ffffe3');
            c.restore();
        }
        if(lead) shockFront(c,r,t,color);
        for(let i=0;i<(lead?75:14);i++) {
            const d=((rng()+t*2.3)%1);
            const q=r*(rng()-.5)*(1.65+2.8*d), p=-r*(.17+d*5.2);
            c.globalAlpha = (1-d)*rng();
            shape(c,[p,q,p-rng()*17,q-4*rng()],i%4?color:'#ffebce',rng()*1.8+1);
        }
        c.globalAlpha=1;
        c.restore();
    }
    function rush(c,t,w,h,stretch,originX,originY) {
        const rng=seeded(420);
        c.save();
        c.translate(originX,originY);
        c.globalCompositeOperation='screen';
        for (let i=0;i<163;i++) {
            const angle=rng()*TAU;
            const v=((2*rng()+t*(2.1+rng()*2))%1);
            const d=(.105+v*.64), l=(.001+rng()*.048)*stretch;
            const dx=cos(angle)*w, dy=sin(angle)*h;
            c.globalAlpha=(.04+rng()*.25)*v;
            shape(c,[d*dx,d*dy,(d+l)*dx,(d+l)*dy], '#e4eaef',.5+rng()*2);
        }
        c.restore();
    }
    function pursuit(c,t,w,h,air,formation) {
        const d=Math.max(w,h), zoom=1+t*.37, turn=.54-.23*t+.042*sin(t*11);
        const buffeting=sin(t*Math.PI)*.0038;
        const leadX=w*(.13*sin(t*4.6-1.2)-.035-.13*smooth((t-.66)*3)+buffeting*sin(43*t));
        const leadY=h*(.098*sin(t*4-1.1)-.05+buffeting*cos(54*t));
        const r=Math.min(111,w*.108)*(1.12-.49*sin(Math.PI*t)+.61*smooth((t-.76)*4));
        box(c,-w/2,-h/2,w,h,'#405058');
        drawBank(c,air.terrain,d*2*zoom,d*1.69*zoom,.19-t*.22,-w*.26*t,-h*.12*t);
        drawBank(c,air.cloud,d*1.87*zoom,d*1.44*zoom,-.34+.37*t,w*.22-w*.48*t,h*.29-h*.51*t,.86);
        drawBank(c,air.cloud,d*2*zoom,d*1.74*zoom,.24+.27*t,w*.18-w*.49*t,h*.16-h*.46*t,.72);
        glow(c,0,-h*.4,1.23*w,h*.65,'#fff0d4',.26);
        // Color spilling from the leading vehicle into suspended ice.
        const heat = formation[0].tier === 6;
        if (heat) {
            c.save();
            c.translate(leadX,leadY); c.rotate(turn);
            glow(c,-r*3,0,r*8,r*2.73,'#ff400f',.83);
            glow(c,-r*1.1,0,r*3.5,r*1.52,'#fda041',.84);
            c.restore();
        }
        for(let j=1; j<formation.length; j++) {
            const p=formation[j], v=clamp(t*1.14-p.delay);
            const posX=(p.x*(1.43-v*.57)+.23*(v-.57))*w;
            const posY=(p.y*(1.1+v*.29)+v*.32-.14)*h;
            const rad=12+p.depth*(30+12*sin(3*t+p.x));
            reentryPod(c,posX,posY,rad,p.angle+.37*t,t,t*3+p.angle,p.color,false);
        }
        reentryPod(c,leadX,leadY,r,turn,t,.29+t*3.32,formation[0].color,true);
        const rng=seeded(357);
        for(let k=0;k<34;k++) {
            const m=(rng()+t*1.6)%1;
            const x=leadX+(rng()-.5)*w*.62-m*w*.4;
            const y=leadY+(rng()-.5)*h*.79-m*h*.34;
            const s=rng()*7*(1-m)+1;
            shape(c,[x,y,x+s,y-1,x+s*2,y+s*.52,x+2,y+s], k%3?'#2a3942ad':'#fbeaae88');
        }
        rush(c,t,w,h,.48,-w*.25,-h*.15);
        c.save();
        c.globalCompositeOperation='screen';
        const front=.10+.27*(sin(11*t)**8) + .7*smooth((t-.89)*9);
        drawBank(c,air.cloud,d*2.56,d*1.91,-.66+t*.36,w*(.51-t),h*(.62-t*1.1),front);
        if (heat) {
            c.save();
            c.translate(leadX,leadY);
            c.rotate(turn);
            glow(c,-r*3,0,r*5.2,r*1.30,'#fa552c',.53);
            glow(c,-r*.12,0,r*1.88,r*1.63,'#ff7f24',.42);
            glow(c,+r*.76,r*.32,r*1.21,r*.83,'#8674ff',.27);
            c.restore();
            // Anamorphic ghosting changes with the vehicle's screen position.
            const a=seeded(2249);
            for (let j=0;j<13;j++) {
                const d=(j-6.4)*r*.84;
                const x=leadX+d*.91+(a()-.5)*r*4, y=leadY-d*.63+(a()-.5)*r*3;
                const k=18+a()*84, alpha=.08+.12*(1+sin(j*1.8+t*7));
                const color=j%3?'#ffac6a':'#83b1dc';
                glow(c,x,y,k*1.32,k*1.27,color,alpha);
                c.globalAlpha=alpha*.35;
                oval(c,x,y,k*.81,k*.79,'#ffe5ae');
                c.globalAlpha=1;
            }
        }
        c.restore();
    }

    function reverse(c,t,w,h,air,formation) {
        const d=Math.max(w,h);
        const approach=t**4;
        box(c,-w/2,-h/2,w,h,vertical(c,-h/2,h,'#496991','#9ca9c2','#d7c7bd','#f7e7cc'));
        c.save();
        c.globalCompositeOperation='screen';
        drawBank(c,air.cloud,d*2,d*1.9,.28+.24*t,-w*.33+t*220,-h*.29,.62);
        drawBank(c,air.cloud,d*2,d*1.78,.48+.22*t,98,256-.34*h*t,.46);
        c.restore();
        const sunX=.30*w-.27*w*approach, sunY=-h*(.19+.58*approach);
        glow(c,sunX,sunY,w*.49,h*.61,'#fffbe0',.91);
        glow(c,sunX,sunY,123,121,'#fffdf5');
        oval(c,sunX,sunY,28,28,'#fffffa');
        const originX = -w*.14+w*.082*approach, originY = -.09*h-.37*h*approach;
        for(let i=formation.length-1;i>=0;i--) {
            const pod = formation[i];
            const a = t**(i===0?6:4.4);
            const x=originX+(.10+a*1.57)*pod.x*w;
            const y=originY+(.06+a)*pod.y*h+(.29*t+.58*a)*h;
            const radius=i===0?6+13*t+94*t**14:2+11*a+pod.depth*5;
            const len=(.14+a*.61)*h;
            c.save();
            c.translate(x,y);
            c.rotate(1.1+.14*t-pod.x);
            shape(c,[-len,-2,0,-radius,0,radius,-len,2], lateral(c,-len,len,'#fff9dd00','#f8e5bf78',pod.color+'d4'));
            glow(c,0,0,radius*8,radius*5,pod.color,.8);
            if(radius>26) {
                capsule(c,radius/85,t*.8,pod.color,.83);
                flare(c,-26,0,radius*.81,'#ffec76');
            } else {
                oval(c,0,0,radius*1.4,radius,'#fffde8');
                flare(c,0,0,radius*3,pod.color);
            }
            c.restore();
        }
        rush(c,t,w,h,.7+t*1.8,originX,originY);
        glow(c,0,140,w*.95,h,'#fff6cc',.87*smooth((t-.9)*10));
    }

    function rockyPlain(c,w,h,air) {
        const rng=seeded(765);
        box(c,-w,-h,w*2,h*2,vertical(c,-h*.6,h,'#776d69','#b9b3a6','#e4c9ac','#c6aa91','#614338'));
        drawBank(c,air.cloud,w*1.6,h*1.2,-.17,0,-h*.23,.27);
        glow(c,w*.34,-h*.34,w,h*.78,'#fff0d4',.72);
        for(let p=0;p<3;p++) {
            let y=h*(.09+.064*p);
            const ridge = [-w,y];
            for(let x=-w;x<w;x+=32) {
                const cliff = Math.max(0,abs(x)/w-.17)*250;
                y=h*(.09+.064*p)-cliff-(12+rng()*19+p*6)*sin(x*.017+p)+rng()*21;
                ridge.push(x,y,x+14,y-(rng()-.41)*38);
            }
            shape(c,[...ridge,w,h,-w,h],['#9d81705c','#92736480','#6f4b3e82'][p]);
        }
        c.save();
        c.translate(0,h*.18);
        shape(c,[-w,0,w,-56,w,h,-w,h],vertical(c,0,h*.42,'#be9273','#a76542','#72412a','#44302a','#170f10'));
        c.globalCompositeOperation='soft-light';
        c.drawImage(air.terrain,-w,8,w*2,h*.58);
        c.globalCompositeOperation='source-over';
        for(let i=0;i<950;i++) {
            const x=(rng()-.5)*w*1.5;
            const y=(rng()**2)*h*.51;
            const radius=(rng()**2)*y*.105+1;
            const shadow=radius*.8;
            oval(c,x+shadow,y+3,radius*1.41,radius*.32,'#28191c7a');
            shape(c,[x-radius,y,x-radius*.44,y-radius*.55,x+radius*.32,y-radius*.6,x+radius,y,x,y+radius*.33],i%3?'#603b2b':'#865c42');
            shape(c,[x-radius,y,x-radius*.44,y-radius*.55,x+radius*.32,y-radius*.6,x+radius*.67,y-radius*.29,x-radius*.51,y-radius*.19],'#ca8d6185');
        }
        c.restore();
        patina(c,-w,-h,w*2,h*2,.10);
    }

    function freightTower(tier) {
        const canvas=surface(356,666), c=canvas.getContext('2d');
        const light=colors[tier];
        const f=tier===6?'#ef551a':tier===5?'#dda43b':'#7688d8';
        c.translate(178,640);
        const rib=lateral(c,-130,253,'#32303b','#49454a','#1e232a','#575b59','#232732','#13161d');
        const spine=lateral(c,-56,119,'#161c27','#544942','#2a292a','#1b1c26','#282d2c');
        // Narrowing the corners makes the tower loom over the low camera.
        shape(c,[-126,-38,-90,-538,-62,-576,65,-576,98,-539,134,-39,110,-3,-100,3],rib);
        for(const dir of [-1,1]) {
            c.save(); c.scale(dir,1);
            shape(c,[45,-44,37,-540,80,-545,131,-79,103,-40],'#131a22');
            shape(c,[77,-50,63,-470,104,-484,134,-101,112,-42],'#515354');
            shape(c,[89,-54,65,-467,84,-479,114,-83,107,-57],'#29303a');
            shape(c,[106,-56,84,-479,95,-482,125,-77],'#a1a49d');
            shape(c,[103,-407,82,-456,73,-543,101,-513,121,-404],'#171c25');
            for (let i=0;i<10;i++) {
                const x=74+i*2.6, y=-413+i*35;
                shape(c,[x,y,x+27,y-5,x+28,y+7,x,y+12],'#161b24');
                shape(c,[x,y,x+26,y-5],'#b1b4a7',1.5);
            }
            shape(c,[39,-97,28,-460,48,-461,69,-106],f);
            shape(c,[43,-97,33,-458,36,-457,52,-103],'#ffd794');
            shape(c,[72,-316,58,-448,39,-433,58,-320],'#262834');
            shape(c,[53,-190,73,-211,82,-106,60,-74],'#171d22');
            shape(c,[81,-63,68,-139,124,-126,148,-72,144,-29,108,-8],'#191f28');
            shape(c,[89,-88,85,-128,119,-122,137,-79,136,-51,119,-46],'#575957');
            box(c,92,-105,24,14,'#161820');
            screw(c,108,-66);
            c.restore();
        }
        shape(c,[-64,-435,47,-444,81,-69,48,-34,-73,-53],spine);
        shape(c,[-59,-368,49,-378,62,-122,32,-84,-53,-95], vertical(c,-390,324,'#141c24','#31282c',f,'#d19b61','#2d2a2d'));
        for(let i=0;i<9;i++) {
            const x=-47+i*12;
            shape(c,[x*.8,-336+(i%2)*35,x,-123,x+6,-109,x+9,-250],i%3===0?'#fff4bc':'#f7dcc886');
        }
        for(let i=0;i<5;i++) {
            const y=-386+i*66;
            shape(c,[-63,y,54,y-12,60,y+6,-64,y+12],'#272931');
            shape(c,[-63,y,54,y-12],'#929087',2);
        }
        glow(c,0,-215,94,202,light,.63);
        glow(c,1,-205,37,129,'#fff4bc',.79);
        shape(c,[-91,-477,-82,-544,85,-553,102,-485,75,-383,-73,-373],'#151b23');
        shape(c,[-94,-454,-71,-545,74,-553,95,-468,70,-438,-65,-424],vertical(c,-541,115,'#555a5d','#202733','#343842','#121820'));
        shape(c,[-83,-500,-62,-555,58,-565,84,-521,48,-490,-59,-481], '#252932');
        shape(c,[-62,-484,-58,-551,52,-558,57,-496],vertical(c,-558,74,'#59626b','#3a4146','#15181d'));
        for(let i=0;i<5;i++) {
            box(c,-46+i*18,-537,13,28,'#141923');
            box(c,-43+i*18,-534,10,5,'#797c79');
        }
        shape(c,[-100,-464,101,-479,103,-457,-97,-442], '#0b1119');
        shape(c,[-90,-457,94,-470],light,5);
        shape(c,[-81,-456,73,-467],'#fffade',1.8);
        shape(c,[-46,-406,49,-412,50,-382,-45,-377],'#0d151a');
        label(c,-28,-386,'L-07',18,'#d3c0a5');
        shape(c,[-104,-97,110,-109,90,-8,-81,-3],'#222933');
        shape(c,[-70,-88,80,-97,66,-59,-65,-47],'#4c5151');
        for(let i=0;i<12;i++) box(c,-58+i*11,-78,6,14,'#141920');
        box(c,-56,-38,127,20,'#0f1118');
        glow(c,0,-452,188,46,light,.6);
        patina(c,-165,-585,325,591,.10,'source-atop');
        return canvas;
    }

    function impactDust(c,t,w) {
        const elapsed=clamp((t-.045)/.62);
        if(!elapsed || elapsed===1) return;
        const rng=seeded(19207), span=Math.min(w,1540);
        c.save();
        c.translate(-.02*w,310);
        for(let i=0;i<60;i++) {
            const sign=i&1?1:-1, speed=rng(), loft=rng();
            const a=clamp((elapsed-rng()*.14)*1.19);
            const lateral=out(a)*speed, x=sign*(107+span*.51*lateral);
            const y=57-145*loft*sin(Math.PI*a)-45*lateral;
            c.globalAlpha=(1-a)*smooth(a*8);
            if(i<21) {
                const r=32+loft*117+90*a;
                glow(c,x,y,r*1.55,r*.69,i%3?'#efcd9d':'#8a633f',.58);
            } else {
                const k=1.4+rng()*3;
                shape(c,[x,y,x+sign*k*.81,y-k,x+sign*k*2,y+1],i%4?'#653c29':'#f5d1a1');
            }
        }
        c.restore();
    }

    function ground(c,t,w,h,still,formation,towers,air) {
        const drop = out(t/.19);
        const shake=sin(t*103)*18*Math.exp(-t*7);
        const sweep = smooth((t-.22)/.57);
        const zoom = .91+out(t)*.12+.11*smooth((t-.69)/.31);
        c.save();
        c.translate(0,shake-11*t);
        c.rotate(-.055-.055*t);
        c.scale(zoom,zoom);
        c.drawImage(still,-w*.70,-h*.70,w*1.4,h*1.4);
        const planes=formation.map((p,i)=>{
            if(!i) return {x:-.02*w,y:339,size:1.08,tier:p.tier};
            const col=(i-1)>>1, side=(i%2===1)?-1:1;
            const x=[.188,.344,.49,.105,.27][col]*side*Math.max(w,800);
            return {x,y:200+29*(i%3),size:[.74,.53,.61,.38,.41][col],tier:p.tier};
        }).sort((a,b)=>a.size-b.size);
        for(let k=0;k<planes.length;k++) {
            const p=planes[k], s=p.size;
            const landing = p.size>1 ? drop : out((t-((k%3)*.035))/.17);
            const x=p.x,y=p.y-1050*(1-landing);
            c.save();
            c.translate(x,y);
            c.rotate(x/Math.max(w,1100)*.16);
            oval(c,-5,0,233*s,26*s,'#2f1a18a6');
            c.drawImage(towers[p.tier],-178*s,-640*s,356*s,666*s);
            if(s<1) glow(c,0,-276*s,266*s,410*s,'#ce9265',.20);
            glow(c,-10,-43*s,334*s,139*s,'#eaaf78',.43-.21*t);
            c.restore();
        }
        impactDust(c,t,w);
        const cloudsSize=Math.max(w,h);
        c.save();
        c.globalCompositeOperation='screen';
        drawBank(c,air.cloud,cloudsSize*1.96,440,-.062,w*(t-.4)*.43,363,.32*(1-t)+.08);
        c.restore();
        const rng=seeded(98132);
        for(let i=0;i<201;i++) {
            const v=rng(), life=(t*1.8+v)%1;
            const x=(rng()-.5)*w*1.34 + 125*life;
            const y=275-350*life*rng()+rng()*125;
            const r=rng()*2.5+.35;
            c.globalAlpha=sin(Math.PI*life)*.78;
            shape(c,[x,y,x+r*2,y-r*.4,x+r,y+r], i%3?'#ffefad':'#6a4235');
        }
        c.globalAlpha=1;
        const beamY=-165+240*sweep;
        const beamX=(sweep-.48)*w*.9;
        const hue=formation[0].color;
        c.translate(0,beamY);
        c.rotate(-.048+.016*sweep);
        c.globalCompositeOperation='lighter';
        c.globalAlpha=clamp((t-.078)*8)*clamp((.973-t)*8);
        glow(c,beamX,0,w*1.1,58,hue,.58);
        glow(c,beamX,0,w*1.5,12,hue,.87);
        shape(c,[-w,0,w,0],hue,4);
        shape(c,[-w,0,w,0],'#fffce3',1.8);
        glow(c,0,0,481,113,hue,.49);
        flare(c,beamX,0,145,hue);
        c.restore();
        glow(c,0,0,w,h,'#fff1d4',.49*(1-out(t/.19)));
        box(c,-w,-h,w*2,h*2,'rgba(255,251,238,'+smooth((t-.92)/.08)+')');
    }

    // The first vehicle signals only the batch's best class. This visual
    // formation is not the draw order and is never used to populate results.
    function craftFormation(tiers) {
        const trail = [[0,0,0],[-.41,.15,.4],[.32,-.24,1.82],[.38,.17,2.1],[-.22,-.27,.59],
            [.19,-.44,1.34],[-.44,-.15,.55],[.16,.34,1.53],[-.2,.32,.9],[.43,-.39,1.74]];
        return [...tiers].sort((a,b)=>b-a).map((tier,i)=>{
            const [x,y,angle]=trail[i];
            return {tier,color:colors[tier],x,y,angle,depth:1-i*.084,delay:i*.012};
        });
    }
    function flight(overlay, tiers) {
        const canvas=overlay.querySelector('canvas');
        // Only reduce the cinematic canvas on slow software renderers.
        // Controls, the switch and the reveal chamber always stay sharp.
        let budget=1450000, previous=0, sluggish=0;
        let f=frame(canvas,budget);
        if(!f) return null;
        const air=atmosphere(), pods=craftFormation(tiers);
        const gantry=surface(600,1460);
        const g=gantry.getContext('2d');
        g.translate(380,825);
        station(g);
        const towers={};
        for(const {tier} of pods) if(!towers[tier]) towers[tier]=freightTower(tier);
        let still=null, raf=0, current, start, span;
        function prepare() {
            if(current!=='orbit' && current!=='ground') { still=null; return; }
            const k=current==='orbit'?1.24:1.4;
            still=surface(f.width*k,f.height*k);
            const c=still.getContext('2d');
            c.translate(still.width/2,still.height/2); c.scale(f.pixel,f.pixel);
            if(current==='orbit') orbitalSky(c,f.viewW,f.viewH,air);
            else rockyPlain(c,f.viewW,f.viewH,air);
        }
        function draw(now) {
            if (previous && budget>440000) {
                const elapsed=now-previous;
                // Dismiss a single stalled frame and long background-tab gaps.
                sluggish = elapsed>32 && elapsed<220 ? sluggish+1 : Math.max(0,sluggish-1);
                if (sluggish>=5) {
                    budget=Math.max(440000,Math.min(f.width*f.height,budget)*.53);
                    f=frame(canvas,budget);
                    sluggish=0;
                }
            }
            previous=now;
            const {c,width,height,pixel,viewW:w,viewH:h}=f;
            const t=clamp((now-start)/span);
            c.save();
            c.translate(width/2,height/2);
            c.scale(pixel,pixel);
            if(current==='orbit') orbitalShot(c,t,w,h,still,pods,gantry);
            else if(current==='descent') pursuit(c,t,w,h,air,pods);
            else if(current==='sky') reverse(c,t,w,h,air,pods);
            else ground(c,t,w,h,still,pods,towers,air);
            c.restore();
            if (t<1) raf=requestAnimationFrame(draw);
        }
        function cut(name,ms) {
            cancelAnimationFrame(raf);
            current=name; span=ms; previous=0;
            prepare();
            start=performance.now();
            draw(start);
        }
        function resize() {
            if(!canvas.clientWidth || !canvas.clientHeight) return;
            f=frame(canvas,budget);
            prepare();
        }
        window.addEventListener('resize',resize);
        return {cut,stop() {
            cancelAnimationFrame(raf);
            window.removeEventListener('resize',resize);
            canvas.width=canvas.height=1;
            still=null;
        }};
    }

    /* ────────── Receiving chamber ────────── */

    function receivingBay(c,w,h) {
        const rng=seeded(672);
        const radius=Math.max(w*.49,740);
        box(c,-w,-h,w*2,h*2,vertical(c,-h/2,h,'#334148','#819499','#e8ebe4','#b2baba','#626f74'));
        for(let i=-9;i<=9;i++) {
            const a=i/11*Math.PI*.5, b=(i+1)/11*Math.PI*.5;
            const x=Math.sin(a)*radius, right=Math.sin(b)*radius;
            const ledge=182+100*(1-Math.cos(a));
            const lighter=i%4===2?'#9daeb3':'#b8c4c4';
            box(c,x,-h*.50,right-x-2,h*.5+ledge,vertical(c,-h*.5,h*.5+ledge,'#586a72',lighter,'#d9dddb','#97a7a8'));
            box(c,x,-h*.5,6,h*.5+ledge,'#788688');
            box(c,x+5,-h*.5,3,h*.5+ledge,'#e9f1ef');
            box(c,x+11,-h*.5,2,h*.5+ledge,'#384b534b');
            box(c,x,ledge-23,right-x,20,'#51676c');
            box(c,x,ledge-17,right-x-3,6,'#ecfbfe');
            if(i%3!==0) {
                const sx=x+9, sy=-124;
                box(c,sx,sy,7,224,'#798e93');
                box(c,sx+3,sy+3,3,217,'#e1fafb');
                box(c,sx,sy-62,right-x-14,52,'#72848b55');
                for(let n=0;n<7;n++) box(c,sx+4,sy-58+n*7,right-x-24,2,'#42596167');
            }
        }
        // Elevated elliptical ceiling, segmented light and curved gantries.
        c.save();
        c.translate(0,-h*.41);
        c.rotate(-.026);
        const R=radius*1.06;
        for (const [r,y,colour] of [[1.09,48,'#718082'],[1.05,41,'#273740'],[1.04,25,'#5c686b'],[1,22,'#afb9ba'],
            [.984,18,'#e2eff1'],[.965,16,'#222f37'],[.92,14,'#5d6c6f'],[.904,11,'#f1ffff'],
            [.89,7,'#cfd9dc'],[.85,6,'#657476'],[.78,-14,'#354850'],[.762,-22,'#7f8c8d'],
            [.73,-27,'#dcebec'],[.718,-27,'#43545c'],[.692,-29,'#829397']]) {
            oval(c,0,y,R*r,208*r,colour);
        }
        for(let i=0;i<44;i++) {
            const a=i*TAU/44;
            shape(c,[cos(a)*R*.854,sin(a)*178+3,cos(a)*R*.786,sin(a)*165-9],'#414c51',7);
            const x=cos(a)*R*.949, y=sin(a)*196+12;
            oval(c,x,y,9,4,'#e7fcff');
            glow(c,x,y,41,25,'#dcfbff',.49);
        }
        oval(c,0,-17,R*.65,120,vertical(c,-120,240,'#cce4eb','#f3f8ee','#c4d1d4'));
        c.restore();
        for(const dir of [-1,1]) {
            c.save();
            c.scale(dir,1);
            for(let i=0;i<10;i++) {
                const x=radius*(.41+.067*i);
                c.beginPath();
                c.moveTo(x,-248);
                c.bezierCurveTo(x-91,-44,x+83,103+rng()*164,x+303,93);
                c.strokeStyle=i%3?'#384a4eb8':'#7c827f'; c.lineWidth=1+rng()*5; c.stroke();
            }
            for(let i=0;i<5;i++) {
                const x=radius*(.40+i*.127), y=164+11*i, bw=73+21*rng(), bh=72+121*rng();
                box(c,x,y-bh,bw,bh,vertical(c,y-bh,bh,'#939fa1','#526269','#223540'),5);
                box(c,x+4,y-bh+6,bw-11,bh*.53,'#394951');
                for(let k=0;k<5;k++) box(c,x+12,y-bh+17+k*5,bw-26,3,'#667579');
                box(c,x+9,y-bh*.31,bw-18,13,'#26323a');
                box(c,x+17,y-bh*.28,8,4,'#a0d6ff');
                box(c,x+5,y-8,bw-10,4,'#17242b');
                box(c,x-12,y-bh+2,12,bh,'#253338');
            }
            c.restore();
        }
        // Ring reflected in the radial floor seams.
        box(c,-w,195,w*2,h,vertical(c,195,295,'#677e87','#b4c2c3','#909c9f','#5b6c71'));
        for(let i=-10;i<=10;i++) {
            const x=radius*i*.15;
            shape(c,[x,195,x*2.48,505],'#273f4875',2);
            shape(c,[x+2,195,x*2.48+3,505],'#e5f0ed73',1);
        }
        for(let i=0;i<6;i++) {
            const y=205+(i**1.8)*12;
            box(c,-w,y,w*2,1.5,'#2338405a');
            box(c,-w,y+2,w*2,1,'#e4ebe6ad');
        }
        oval(c,-21,318,radius*.79,103,'#485f682b');
        oval(c,-21,317,radius*.79,103,'#293f4663',6);
        oval(c,-21,316,radius*.78,102,'#e7fcffa3',2);
        oval(c,-21,312,radius*.65,84,'#2738415c',2);
        glow(c,-40,215,radius*.96,92,'#e4f5f8',.43);
        glow(c,-76,-34,radius*1.1,489,'#f8ffff',.68);
        for (let i=0;i<118;i++) {
            const x=(rng()-.5)*w,y=(rng()-.5)*h;
            const a=rng()*2.4;
            oval(c,x,y,a,a,'#ffffff9a');
        }
        patina(c,-w,-h,w*2,h*2,.074);
    }
    // One environment per batch, moved between cards. No canvas copies of
    // the room are accumulated when the viewer advances through ten units.
    let room;
    function chamber(parent) {
        if(!room) {
            room = surface(1,1);
            room.setAttribute('aria-hidden','true');
            window.addEventListener('resize',refreshRoom);
        }
        parent.appendChild(room);
        refreshRoom();
    }
    function refreshRoom() {
        if(!room?.isConnected || !room.clientWidth || !room.clientHeight) return;
        if(room.dataset.view===room.clientWidth+'x'+room.clientHeight) return;
        const f=frame(room);
        if (!f) { room.remove(); release(); return; }
        const {c,width,height,pixel,viewW:w,viewH:h}=f;
        c.save(); c.translate(width/2,height/2); c.scale(pixel,pixel);
        receivingBay(c,w,h);
        c.restore();
        room.dataset.view=room.clientWidth+'x'+room.clientHeight;
    }
    function release() {
        window.removeEventListener('resize',refreshRoom);
        if(room) room.width=room.height=1;
        room=null;
    }
    window.RecruitmentCinema=Object.freeze({mountSwitch,flight,chamber,release});
})();
