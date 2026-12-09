// 首页演示场景数据。全部由站点自己的 FishCore 离线逐帧推理生成：
//   assets/demo-videos/ifremer-scene.json  Ifremer/FishTrack23 真实视频（场景一）
//   assets/fdwe/scene-fdwe.json       FDWE 测试集 10 张随机图（R8/R3c 场景二）
//   assets/synthetic/scene-synthetic.json  合成 ArUco 视频（R10/R3c 场景二）
//   assets/brackish/scene-brackish.json     Brackish 水下视频（R6/R3c 场景三）
// 不在这里手写任何逐帧框；文件缺失时对应场景自动跳过。
window.FISHFISH_SCENE_READY = (async function () {
  const urls = {
    ifremer: "assets/demo-videos/ifremer-scene.json",
    fdwe: "assets/fdwe/scene-fdwe.json",
    synthetic: "assets/synthetic/scene-synthetic.json",
    brackish: "assets/brackish/scene-brackish.json",
    fishvis: "assets/demo-videos/fishvis-scene.json",
    griidc: "assets/demo-videos/griidc-scene.json"
  };
  const out = {};
  for (const [k, u] of Object.entries(urls)) {
    try { const r = await fetch(u); if (r.ok) out[k] = await r.json(); }
    catch (e) { console.warn("scene load failed", k, e); }
  }
  return out;
})();
