(function(){
  "use strict";

  const STORAGE_KEY="companion_architecture_interface_settings_v1";
  const base={
    mode:"dark",bg:"#0d1220",panel:"#151c2e",surface:"#1b2438",surface2:"#222e47",
    line:"#34405c",text:"#eef3ff",muted:"#aab7d0",accent:"#8aa4ff",accentInk:"#071020",
    canvas:"#0d1424",grid:"#263653",danger:"#ff7d91",success:"#67d6a0",warning:"#efbd62",pattern:"dots"
  };
  const theme=(id,name,values={})=>Object.freeze({id,name,...base,...values});
  const themes=Object.freeze([
    theme("standard","Стандартное"),
    theme("parchment","Parchment Brass",{mode:"light",bg:"#e8ddc5",panel:"#f6eddc",surface:"#fff8e8",surface2:"#eadbbd",line:"#8c7552",text:"#2b2118",muted:"#665642",accent:"#9a641f",accentInk:"#fff9eb",canvas:"#ded0b4",grid:"#b7a687",danger:"#a43f42",success:"#38714e",warning:"#966419"}),
    theme("obsidian","Obsidian Neon",{bg:"#05070d",panel:"#0a101b",surface:"#101927",surface2:"#152337",line:"#29425b",text:"#efffff",muted:"#9ac0c8",accent:"#31e6d3",accentInk:"#031311",canvas:"#050a12",grid:"#193346",danger:"#ff5f86",success:"#38e6a0",warning:"#ffd15c"}),
    theme("frost","Frost Glass",{mode:"light",bg:"#dcecf2",panel:"#eff8fb",surface:"#ffffff",surface2:"#d6e9f1",line:"#7996a5",text:"#172d38",muted:"#506d79",accent:"#247ea2",accentInk:"#000000",canvas:"#d4e7ee",grid:"#a9c5d1",danger:"#b53f5d",success:"#247a5c",warning:"#986617"}),
    theme("forge","Forge Ember",{bg:"#140b08",panel:"#24120e",surface:"#321912",surface2:"#462319",line:"#70402e",text:"#fff3e9",muted:"#d0a38a",accent:"#ff7a2f",accentInk:"#211007",canvas:"#100806",grid:"#4c2418",danger:"#ff6076",success:"#64d48d",warning:"#ffbe47"}),
    theme("temple","Emerald Temple",{bg:"#07140f",panel:"#0d2118",surface:"#123025",surface2:"#194331",line:"#2d6650",text:"#edfff6",muted:"#9bc4af",accent:"#59d99c",accentInk:"#062016",canvas:"#07130e",grid:"#1d4433",danger:"#ff7185",success:"#62e2aa",warning:"#e9c55b"}),
    theme("chrome","Rose Chrome",{bg:"#171218",panel:"#251d27",surface:"#332735",surface2:"#48364a",line:"#755c78",text:"#fff4fc",muted:"#c9a9c3",accent:"#ee8fc2",accentInk:"#2a1020",canvas:"#130f16",grid:"#49354a",danger:"#ff6c86",success:"#6dd8aa",warning:"#f1c068"}),
    theme("arcade","Acid Arcade",{bg:"#080a05",panel:"#11160b",surface:"#19220e",surface2:"#263315",line:"#4e6828",text:"#f7ffe9",muted:"#b4ca8a",accent:"#b6f23a",accentInk:"#132000",canvas:"#070904",grid:"#31451b",danger:"#ff4f87",success:"#66e884",warning:"#ffd34d"}),
    theme("abyss","Abyssal Tide",{bg:"#06101b",panel:"#0a1b2a",surface:"#10283b",surface2:"#15394f",line:"#285a70",text:"#eafaff",muted:"#8eb9c8",accent:"#37b9d5",accentInk:"#03191f",canvas:"#050e18",grid:"#183c50",danger:"#ff6f91",success:"#55d8aa",warning:"#eabd5e"}),
    theme("editorial","Editorial Mono",{mode:"light",bg:"#e6e6e2",panel:"#f7f7f3",surface:"#ffffff",surface2:"#ddddda",line:"#777773",text:"#181818",muted:"#585855",accent:"#242424",accentInk:"#ffffff",canvas:"#dededa",grid:"#bdbdb8",danger:"#a52f39",success:"#286b49",warning:"#8b5a16"}),
    theme("prism","Hyper Prism Apex",{bg:"#10091e",panel:"#1b1030",surface:"#271641",surface2:"#38205a",line:"#654884",text:"#fff5ff",muted:"#c5a7da",accent:"#ed70ff",accentInk:"#25052b",canvas:"#0d0719",grid:"#3c2456",danger:"#ff668a",success:"#52e7b0",warning:"#ffd05e"}),
    theme("aurora-flux","Aurora Flux",{bg:"#061318",panel:"#0c2025",surface:"#123037",surface2:"#19454c",line:"#2f6670",text:"#edfffd",muted:"#9fc9c5",accent:"#65e0c2",accentInk:"#05201a",canvas:"#061116",grid:"#21434a",danger:"#ff7191",success:"#58dda8",warning:"#f0c85f"}),
    theme("solar-flare","Solar Day",{mode:"light",bg:"#f3d979",panel:"#fff1b5",surface:"#fff9dc",surface2:"#e8c958",line:"#8e7327",text:"#302400",muted:"#6d5b25",accent:"#db5b12",accentInk:"#2b0c00",canvas:"#ecd16d",grid:"#bea33e",danger:"#a93245",success:"#367044",warning:"#8d5800",pattern:"lines"}),
    theme("candy-heat","Bubblegum Pop",{mode:"light",bg:"#f7dff0",panel:"#fff4fb",surface:"#ffffff",surface2:"#e9d5f4",line:"#9d72a3",text:"#34223b",muted:"#705d78",accent:"#00a9c7",accentInk:"#001f26",canvas:"#f1dceb",grid:"#c69fc4",danger:"#c63769",success:"#23785c",warning:"#916017",pattern:"cross"}),
    theme("toxic-mint","Toxic Slime",{bg:"#0b0610",panel:"#160a1c",surface:"#22102a",surface2:"#32153e",line:"#684777",text:"#fbffec",muted:"#c8b4d1",accent:"#b9ff00",accentInk:"#142000",canvas:"#08040c",grid:"#553063",danger:"#ff4d88",success:"#b9ff00",warning:"#ffe34d",pattern:"cross"}),
    theme("royal-blood","Royal Blood",{bg:"#16070d",panel:"#260d17",surface:"#361321",surface2:"#4c1c2e",line:"#78344a",text:"#fff2f5",muted:"#d3a1ad",accent:"#e55278",accentInk:"#25060f",canvas:"#12050a",grid:"#4b1c2c",danger:"#ff6a88",success:"#5fd3a0",warning:"#efbf5a"}),
    theme("peach-plasma","Peach Plasma",{mode:"light",bg:"#f0d7cc",panel:"#fff0e8",surface:"#fff9f5",surface2:"#ead0c5",line:"#a87569",text:"#35211d",muted:"#72554e",accent:"#db6f58",accentInk:"#2a0c07",canvas:"#e8cbc0",grid:"#c69f91",danger:"#b23c55",success:"#34745b",warning:"#98621b"}),
    theme("deep-velvet","Deep Velvet",{bg:"#100a18",panel:"#1b1128",surface:"#28193a",surface2:"#39234f",line:"#624879",text:"#faf3ff",muted:"#c0a6cf",accent:"#aa78df",accentInk:"#1c0b2b",canvas:"#0d0814",grid:"#3d2850",danger:"#f66e92",success:"#68d4a9",warning:"#eac269"}),
    theme("citrus-storm","Lemonade Navy",{mode:"light",bg:"#e8e49e",panel:"#fffbd2",surface:"#ffffff",surface2:"#d7d36f",line:"#72703e",text:"#17213a",muted:"#555c64",accent:"#1f407d",accentInk:"#ffffff",canvas:"#dfdc91",grid:"#b2af67",danger:"#ad3850",success:"#347151",warning:"#8e6110",pattern:"grid"}),
    theme("arctic-laser","Arctic Laser",{bg:"#07121d",panel:"#0c2030",surface:"#122e43",surface2:"#194158",line:"#32627b",text:"#eefaff",muted:"#9cbfd0",accent:"#62d9ff",accentInk:"#08202a",canvas:"#06101a",grid:"#204157",danger:"#ff7294",success:"#55dcad",warning:"#efc466"}),
    theme("liquid-sunset","Coastal Coral",{mode:"light",bg:"#cfe6e3",panel:"#ebf7f5",surface:"#ffffff",surface2:"#bddbd7",line:"#648b89",text:"#173334",muted:"#4f6d6d",accent:"#e2614f",accentInk:"#2b0905",canvas:"#c8e0dd",grid:"#96bbb7",danger:"#b83f55",success:"#27755d",warning:"#916017",pattern:"cross"}),
    theme("midnight-mint","Night Gold",{bg:"#070a14",panel:"#10162a",surface:"#19213a",surface2:"#26304e",line:"#525d7b",text:"#fff9e3",muted:"#c5bca0",accent:"#f2c14e",accentInk:"#261b00",canvas:"#050810",grid:"#313b5c",danger:"#ff657d",success:"#65d29a",warning:"#f2c14e",pattern:"lines"}),
    theme("sunbleach","Desert Clay",{mode:"light",bg:"#ddbea7",panel:"#f4ded0",surface:"#fff3e9",surface2:"#cf9f84",line:"#895d49",text:"#321e17",muted:"#6e4d40",accent:"#a83f2d",accentInk:"#fff7f1",canvas:"#d7b59e",grid:"#ad8068",danger:"#9e3042",success:"#3d6f50",warning:"#875310",pattern:"lines"}),
    theme("volt-violet","Lavender Day",{mode:"light",bg:"#ddd8f2",panel:"#f3f0ff",surface:"#ffffff",surface2:"#d1c8eb",line:"#8176a4",text:"#29213d",muted:"#615876",accent:"#7654c8",accentInk:"#ffffff",canvas:"#d8d2ee",grid:"#afa5cb",danger:"#ae3f61",success:"#33745a",warning:"#8e611b",pattern:"cross"}),
    theme("ember-rose","Signal Red",{bg:"#0e0e10",panel:"#18181b",surface:"#252529",surface2:"#34343a",line:"#64646c",text:"#fff8f8",muted:"#bdb8bb",accent:"#ff334f",accentInk:"#260006",canvas:"#09090b",grid:"#3b3b40",danger:"#ff334f",success:"#62d69a",warning:"#f3c24f",pattern:"lines"}),
    theme("gilded-ocean","Cobalt Orange",{bg:"#071335",panel:"#0b1d4d",surface:"#102a68",surface2:"#173a86",line:"#4064aa",text:"#f3f7ff",muted:"#a9b9dc",accent:"#ff922e",accentInk:"#2b1100",canvas:"#050e29",grid:"#294b8b",danger:"#ff5e78",success:"#5fd5a0",warning:"#ffbd4a",pattern:"cross"}),
    theme("pixel-lime","Game Boy",{mode:"light",bg:"#9cab65",panel:"#c6cf84",surface:"#dce59b",surface2:"#aeb96e",line:"#4f5d38",text:"#1d2a1d",muted:"#45543a",accent:"#365b3c",accentInk:"#f3ffd0",canvas:"#b7c477",grid:"#7e8e52",danger:"#7c2938",success:"#2d633d",warning:"#6c5713",pattern:"grid"}),
    theme("porcelain-sky","Apricot Teal",{mode:"light",bg:"#efc6a5",panel:"#ffe3ca",surface:"#fff5e8",surface2:"#dcae87",line:"#8b6954",text:"#153237",muted:"#536766",accent:"#087b78",accentInk:"#ffffff",canvas:"#e6ba98",grid:"#b98969",danger:"#aa3951",success:"#2e7259",warning:"#8d5a13",pattern:"cross"}),
    theme("crimson-veil","Cherry Porcelain",{mode:"light",bg:"#eee4df",panel:"#fff8f4",surface:"#ffffff",surface2:"#ead5d1",line:"#9b716f",text:"#371d21",muted:"#725459",accent:"#b51f3f",accentInk:"#ffffff",canvas:"#e8ddd8",grid:"#c4aaa5",danger:"#b51f3f",success:"#327057",warning:"#925f16",pattern:"lines"}),
    theme("titanium-fire","Titanium Fire",{bg:"#111214",panel:"#1c1f23",surface:"#292d32",surface2:"#3b4046",line:"#626970",text:"#f7f8f8",muted:"#b8bdc2",accent:"#ff8a3d",accentInk:"#271306",canvas:"#0e0f11",grid:"#383d42",danger:"#ff657c",success:"#65d399",warning:"#f3bd52"}),
    theme("hologram-rift","Synthwave Split",{bg:"#070828",panel:"#111044",surface:"#1c185b",surface2:"#2b2275",line:"#654d9c",text:"#fff3ff",muted:"#b9aed9",accent:"#ff4fd8",accentInk:"#2b0425",canvas:"#05051e",grid:"#332c75",danger:"#ff5775",success:"#43e4c0",warning:"#ffe24f",pattern:"cross"}),
    theme("molten-core","Copper Patina",{bg:"#17100b",panel:"#281b13",surface:"#39261b",surface2:"#4c3527",line:"#765b49",text:"#f4fff9",muted:"#cbb9a9",accent:"#45d8c3",accentInk:"#06231f",canvas:"#120c08",grid:"#51382a",danger:"#ff687f",success:"#58d69d",warning:"#e8b45c",pattern:"grid"}),
    theme("black-ice","Concrete Orange",{mode:"light",bg:"#d7d9dc",panel:"#eff0f1",surface:"#ffffff",surface2:"#c8cbd0",line:"#73777e",text:"#23262b",muted:"#5d6269",accent:"#d65a18",accentInk:"#2a0d00",canvas:"#d1d3d6",grid:"#a6a9ae",danger:"#aa374d",success:"#307151",warning:"#915d10",pattern:"grid"}),
    theme("mercury-flow","Mercury Flow",{bg:"#101216",panel:"#1b1e23",surface:"#282c32",surface2:"#393e45",line:"#60676f",text:"#f7f8fa",muted:"#b6bbc2",accent:"#b9c5d3",accentInk:"#15191e",canvas:"#0d0f12",grid:"#383d44",danger:"#ef7186",success:"#62ca98",warning:"#e2bb5e"}),
    theme("velvet-smoke","Coffee House",{bg:"#17110d",panel:"#251b15",surface:"#35261d",surface2:"#493529",line:"#735b49",text:"#fff8ed",muted:"#cebca9",accent:"#d2a66f",accentInk:"#251509",canvas:"#120d0a",grid:"#4c392d",danger:"#f06d7e",success:"#74cb98",warning:"#e5b762",pattern:"lines"}),
    theme("reactor-grid","Phosphor Terminal",{bg:"#000500",panel:"#020c04",surface:"#07150a",surface2:"#0d2312",line:"#1e5b2a",text:"#caffc8",muted:"#82b987",accent:"#39ff5a",accentInk:"#001904",canvas:"#000300",grid:"#123a1b",danger:"#ff5f76",success:"#39ff5a",warning:"#d9ff45",pattern:"scan"}),
    theme("noir-scan","Noir Scan",{bg:"#080808",panel:"#111111",surface:"#1b1b1b",surface2:"#292929",line:"#505050",text:"#f5f5f5",muted:"#b5b5b5",accent:"#e4e4e4",accentInk:"#111111",canvas:"#070707",grid:"#303030",danger:"#ff6b7c",success:"#6bd19a",warning:"#e6c15d"}),
    theme("overdrive-x","Infrared Blue",{bg:"#050c1a",panel:"#0b1830",surface:"#122543",surface2:"#1b365b",line:"#385b83",text:"#f2f8ff",muted:"#9db4cc",accent:"#ff4938",accentInk:"#270400",canvas:"#040914",grid:"#233f65",danger:"#ff4938",success:"#55d6a5",warning:"#ffc857",pattern:"scan"}),
    theme("studio-light","Mint Paper",{mode:"light",bg:"#dbe9df",panel:"#f1faf3",surface:"#ffffff",surface2:"#d0e3d5",line:"#718d78",text:"#173022",muted:"#506c59",accent:"#267a55",accentInk:"#ffffff",canvas:"#d5e5d9",grid:"#a9c1af",danger:"#ad3c55",success:"#267a55",warning:"#906218",pattern:"grid"}),
    theme("high-contrast","High Contrast",{bg:"#000000",panel:"#080808",surface:"#141414",surface2:"#222222",line:"#8a8a8a",text:"#ffffff",muted:"#d0d0d0",accent:"#ffd800",accentInk:"#000000",canvas:"#000000",grid:"#3d3d3d",danger:"#ff6680",success:"#63f59a",warning:"#ffd800"})
  ]);

  const byId=Object.freeze(Object.fromEntries(themes.map(item=>[item.id,item])));
  const motionByTheme=Object.freeze({
    standard:"soft",parchment:"paper",obsidian:"neon",frost:"glass",forge:"industrial",temple:"elegant",chrome:"elegant",arcade:"pop",
    abyss:"flow",editorial:"paper",prism:"neon","aurora-flux":"flow","solar-flare":"pop","candy-heat":"pop","toxic-mint":"neon","royal-blood":"elegant",
    "peach-plasma":"paper","deep-velvet":"elegant","citrus-storm":"paper","arctic-laser":"flow","liquid-sunset":"glass","midnight-mint":"elegant",
    sunbleach:"paper","volt-violet":"glass","ember-rose":"industrial","gilded-ocean":"industrial","pixel-lime":"terminal","porcelain-sky":"paper",
    "crimson-veil":"paper","titanium-fire":"industrial","hologram-rift":"neon","molten-core":"industrial","black-ice":"crisp","mercury-flow":"crisp",
    "velvet-smoke":"paper","reactor-grid":"terminal","noir-scan":"terminal","overdrive-x":"terminal","studio-light":"glass","high-contrast":"crisp"
  });
  function colorMix(color,amount,other){return `color-mix(in srgb, ${color} ${amount}%, ${other})`;}
  function apply(id){
    const selected=byId[id]||themes[0];
    const root=document.documentElement;
    const light=selected.mode==="light";
    const patterns={
      dots:{image:`radial-gradient(circle at 1px 1px, ${selected.grid} 1px, transparent 1.3px)`,size:"24px 24px"},
      grid:{image:`linear-gradient(${selected.grid} 1px, transparent 1px), linear-gradient(90deg, ${selected.grid} 1px, transparent 1px)`,size:"24px 24px"},
      lines:{image:`linear-gradient(${selected.grid} 1px, transparent 1px), linear-gradient(90deg, ${selected.grid} 1px, transparent 1px)`,size:"24px 24px"},
      cross:{image:`linear-gradient(${selected.grid} 1px, transparent 1px), linear-gradient(90deg, ${selected.grid} 1px, transparent 1px), radial-gradient(circle, ${selected.grid} 1px, transparent 1.4px)`,size:"48px 48px,48px 48px,12px 12px"},
      scan:{image:`linear-gradient(${selected.grid} 1px, transparent 1px), linear-gradient(90deg, ${selected.grid} 1px, transparent 1px), radial-gradient(circle at 1px 1px, ${selected.grid} 1px, transparent 1.4px)`,size:"48px 48px,48px 48px,12px 12px"}
    };
    const pattern=patterns[selected.pattern]||patterns.dots;
    const capsulePalette=light?{
      blue:"#286fa8",violet:"#7357b8",cyan:"#167f7b",green:"#2f7d58",amber:"#9a641f",rose:"#a63f68",magenta:"#8d4f9a",slate:"#5f6c82"
    }:{
      blue:"#68a8ff",violet:"#a98bff",cyan:"#54c9c0",green:"#63cf96",amber:"#e5ad60",rose:"#e77d9f",magenta:"#dc84e6",slate:"#8fa1bf"
    };
    const vars={
      "--bg":selected.bg,"--panel":selected.panel,"--panel2":selected.surface,"--panel3":selected.surface2,
      "--surface":selected.panel,"--surface2":selected.surface,"--surface3":selected.surface2,
      "--line":selected.line,"--line2":colorMix(selected.accent,48,selected.line),"--line-strong":colorMix(selected.accent,62,selected.line),
      "--text":selected.text,"--text-soft":colorMix(selected.text,88,selected.muted),"--muted":selected.muted,
      "--accent":selected.accent,"--accent2":colorMix(selected.accent,82,light?"#172231":"#ffffff"),"--accent-ink":selected.accentInk,
      "--accent-soft":colorMix(selected.accent,18,selected.surface),"--accent-hover":colorMix(selected.accent,28,selected.surface),
      "--good":selected.success,"--success":selected.success,"--warn":selected.warning,"--warning":selected.warning,
      "--bad":selected.danger,"--danger":selected.danger,"--violet":colorMix(selected.accent,65,"#c575ff"),
      "--canvas-bg":selected.canvas,"--canvas-grid":selected.grid,"--input-bg":colorMix(selected.surface,76,selected.canvas),
      "--canvas-pattern":pattern.image,"--canvas-pattern-size":pattern.size,
      "--capsule-primary":selected.accent,"--capsule-blue":capsulePalette.blue,"--capsule-violet":capsulePalette.violet,
      "--capsule-cyan":capsulePalette.cyan,"--capsule-green":capsulePalette.green,"--capsule-amber":capsulePalette.amber,
      "--capsule-rose":capsulePalette.rose,"--capsule-magenta":capsulePalette.magenta,"--capsule-slate":capsulePalette.slate,
      "--capsule-tint":light?"11%":"17%","--capsule-head-tint":light?"17%":"24%",
      "--card-bg":colorMix(selected.surface,86,selected.panel),"--card-border":colorMix(selected.accent,42,selected.line),
      "--selected-bg":colorMix(selected.accent,22,selected.surface),"--selected-border":colorMix(selected.accent,78,selected.line),
      "--toolbar-bg":colorMix(selected.panel,92,selected.bg),"--code-bg":colorMix(selected.canvas,88,selected.bg),
      "--overlay":light?"rgba(25,35,48,.46)":"rgba(0,0,0,.64)","--shadow":light?"0 18px 48px rgba(38,53,70,.22)":"0 18px 52px rgba(0,0,0,.45)",
      "--scroll-track":colorMix(selected.panel,92,selected.bg),
      "--scroll-thumb":colorMix(selected.muted,light?38:42,selected.panel),
      "--scroll-thumb-hover":colorMix(selected.accent,light?30:34,selected.surface),
      "--theme-decoration":`radial-gradient(circle at 88% -10%, ${colorMix(selected.accent,18,"transparent")} 0, transparent 34%), linear-gradient(155deg, ${selected.bg}, ${colorMix(selected.bg,88,selected.panel)} 70%)`
    };
    for(const [name,value] of Object.entries(vars))root.style.setProperty(name,value);
    root.dataset.uiTheme=selected.id;
    root.dataset.uiThemeMode=selected.mode;
    root.dataset.uiMotion=motionByTheme[selected.id]||"soft";
    root.style.colorScheme=selected.mode;
    void window.desktopAPI?.ui?.setTitleBarTheme?.({color:selected.panel,symbolColor:selected.text});
    return selected;
  }
  function readSavedTheme(){
    try{return JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}").themeId||"standard";}catch(error){return "standard";}
  }
  function luminance(hex){
    const raw=String(hex).replace("#","");
    const full=raw.length===3?raw.split("").map(v=>v+v).join(""):raw;
    const rgb=[0,2,4].map(index=>parseInt(full.slice(index,index+2),16)/255).map(v=>v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4));
    return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
  }
  function contrast(a,b){const l1=luminance(a),l2=luminance(b);return (Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);}
  window.InterfaceThemes=Object.freeze({themes,byId,motionByTheme,defaultId:"standard",apply,readSavedTheme,contrast});
  apply(readSavedTheme());
  window.addEventListener?.("storage",event=>{if(event.key===STORAGE_KEY)apply(readSavedTheme());});
})();
