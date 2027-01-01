import * as Cesium from 'cesium';
import { HAZARDS, MAX_ZOOM, tileUrl } from './hazard.js';
import { MINATO } from './geo.js';

const TILESET = 'https://api.plateauview.mlit.go.jp/datacatalog/3dtiles/13103-bldg-lod1-latest/tileset.json';
const GEOID = 36.7; // 東京付近のジオイド高（m）。地形を使えないとき建物を地面に下ろす量
const C = Cesium.Color;
const css = (s) => C.fromCssColorString(s);

export async function createMap(el, { onPick, onError }) {
  const token = import.meta.env.VITE_CESIUM_TOKEN;
  if (token) Cesium.Ion.defaultAccessToken = token;

  const viewer = new Cesium.Viewer(el, {
    baseLayer: false,
    animation: false, timeline: false, geocoder: false, homeButton: false,
    sceneModePicker: false, baseLayerPicker: false, navigationHelpButton: false,
    infoBox: false, selectionIndicator: false, fullscreenButton: false,
    // 画面に変化があるときだけ描画し、GPUを休ませる
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
  });
  const { scene, camera } = viewer;
  const redraw = () => scene.requestRender();
  scene.globe.baseColor = css('#ffffff');
  scene.globe.depthTestAgainstTerrain = true;
  scene.skyAtmosphere.show = false;
  scene.fog.enabled = true;
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

  viewer.creditDisplay.addStaticCredit(new Cesium.Credit('<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>', true));
  const rect = Cesium.Rectangle.fromDegrees(MINATO.west, MINATO.south, MINATO.east, MINATO.north);
  const baseMap = viewer.imageryLayers.addImageryProvider(
    new Cesium.UrlTemplateImageryProvider({
      url: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
      maximumLevel: 18,
      credit: new Cesium.Credit('<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>', true),
    })
  );
  baseMap.alpha = 0.5; // 地図の文字を淡くし、浸水の色と経路を目立たせる
  const hazardLayers = {};
  for (const kind of Object.keys(HAZARDS)) {
    const layer = viewer.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({
        url: tileUrl(kind), rectangle: rect, minimumLevel: 11, maximumLevel: MAX_ZOOM,
        credit: new Cesium.Credit('<a href="https://disaportal.gsi.go.jp/" target="_blank">ハザードマップポータルサイト</a>', true),
      }),
    );
    layer.alpha = 0.75;
    layer.show = false;
    layer.minificationFilter = layer.magnificationFilter = Cesium.TextureMagnificationFilter.NEAREST;
    hazardLayers[kind] = layer;
  }

  // 地形：トークンがあり、読み込めたときだけ使う
  // 画面の拡大率に合わせて細かく描く（GPU負荷を抑えるため1.5倍まで）
  viewer.useBrowserRecommendedResolution = false;
  const setQuality = (light) => {
    const dpr = window.devicePixelRatio || 1;
    viewer.resolutionScale = (light ? 0.75 : Math.min(dpr, 1.5)) / dpr;
    scene.globe.maximumScreenSpaceError = light ? 2 : 1.3; // 小さいほど地図が細かい
  };
  setQuality(false);

  let hasTerrain = false;
  if (token) {
    try {
      viewer.terrainProvider = await Cesium.createWorldTerrainAsync();
      hasTerrain = true;
    } catch (e) {
      console.error(e);
      onError('地形を読み込めないため、平らな地面で表示しています。');
    }
  }

  const look = (lon, lat, range, duration = 1.2) => {
    const sphere = new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(lon, lat, hasTerrain ? 40 : 0), 1);
    camera.flyToBoundingSphere(sphere, {
      duration,
      offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(-20), Cesium.Math.toRadians(-42), range),
    });
  };
  look(139.752, 35.642, 3200, 0);

  // 建物：LOD1だけを読み込む
  let tileset = null;
  let routeLines = [];
  // 経路を表示している間は、建物を透かして道が見えるようにする
  const setAlpha = (a) => {
    if (tileset) tileset.style = new Cesium.Cesium3DTileStyle({ color: `color("#ffffff", ${a})` });
  };
  // 現在時刻の太陽に左右されない固定の光
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(139.745, 35.65));
  scene.light = new Cesium.DirectionalLight({
    direction: Cesium.Cartesian3.normalize(
      Cesium.Matrix4.multiplyByPointAsVector(enu, new Cesium.Cartesian3(0.5, 0.6, -1), new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    ),
    intensity: 2.6,
  });
  Cesium.Cesium3DTileset.fromUrl(TILESET, { maximumScreenSpaceError: 24, cacheBytes: 256 * 1024 * 1024 })
    .then((t) => {
      tileset = scene.primitives.add(t);
      t.allTilesLoaded.addEventListener(redraw);
      if (!hasTerrain) {
        const up = (h) => Cesium.Cartesian3.fromDegrees(139.745, 35.65, h);
        t.modelMatrix = Cesium.Matrix4.fromTranslation(Cesium.Cartesian3.subtract(up(-GEOID), up(0), new Cesium.Cartesian3()));
      }
      setAlpha(routeLines.length ? 0.45 : 1);
      redraw();
    })
    .catch((e) => {
      console.error(e);
      onError('建物データを読み込めませんでした。浸水想定と避難所は使えます。');
    });

  // クリック
  new Cesium.ScreenSpaceEventHandler(scene.canvas).setInputAction((ev) => {
    const hit = scene.pick(ev.position);
    if (hit?.id?.shelter) return onPick({ shelter: hit.id.shelter });
    const ray = camera.getPickRay(ev.position);
    let pos = scene.globe.pick(ray, scene);
    let height = null;
    if (hit instanceof Cesium.Cesium3DTileFeature) {
      if (scene.pickPositionSupported) pos = scene.pickPosition(ev.position) ?? pos;
      const h = Number(hit.getProperty('bldg:measuredHeight') ?? hit.getProperty('計測高さ'));
      if (h > 0) height = h;
    }
    if (!pos) return;
    const c = Cesium.Cartographic.fromCartesian(pos);
    onPick({
      point: { lon: Cesium.Math.toDegrees(c.longitude), lat: Cesium.Math.toDegrees(c.latitude) },
      buildingHeight: height,
    });
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  const CLAMP = Cesium.HeightReference.CLAMP_TO_GROUND;
  const REL = Cesium.HeightReference.RELATIVE_TO_TERRAIN; // 屋根ではなく地面から測る
  const dot = (p, color, size, extra = {}) =>
    viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(p.lon, p.lat),
      point: { pixelSize: size, color, outlineColor: C.WHITE, outlineWidth: 2, heightReference: CLAMP, disableDepthTestDistance: Infinity },
      ...extra,
    });

  let shelterDots = [];
  let marks = [];
  const clear = (list) => list.forEach((e) => viewer.entities.remove(e));

  return {
    hasTerrain,
    look,
    setHazard(kind) {
      for (const [k, l] of Object.entries(hazardLayers)) l.show = k === kind;
      redraw();
    },
    setLight(on) {
      setQuality(on);
      if (tileset) tileset.maximumScreenSpaceError = on ? 48 : 24;
      redraw();
    },
    setShelters(list) {
      clear(shelterDots);
      shelterDots = list.map((s) => {
        const color = s.closed || !s.depth ? '#7b8790' : s.depth.rank ? '#c2410c' : '#0b6e4f';
        const e = dot(s, css(color), 11);
        e.shelter = s;
        return e;
      });
      redraw();
    },
    setOrigin(p, depth) {
      clear(marks);
      marks = [dot(p, css('#0b4f8a'), 15)];
      // 想定浸水深の上限を、水の柱として建物の横に立てる
      if (depth?.max) {
        marks.push(
          viewer.entities.add({
            position: Cesium.Cartesian3.fromDegrees(p.lon, p.lat),
            ellipse: {
              semiMajorAxis: 35, semiMinorAxis: 35,
              height: 0, heightReference: REL,
              extrudedHeight: depth.max, extrudedHeightReference: REL,
              material: css('#1d7fd1').withAlpha(0.45),
            },
          })
        );
      }
      redraw();
    },
    /** main: 太線（浸水区間はオレンジ）、other: 比較用の灰色の線 */
    setRoute(main, { other = null, straight = false, keepView = false } = {}) {
      clear(routeLines);
      routeLines = [];
      setAlpha(main ? 0.45 : 1);
      const line = (coords, width, material, zIndex) =>
        routeLines.push(
          viewer.entities.add({
            polyline: {
              positions: Cesium.Cartesian3.fromDegreesArray(coords.flat()),
              width, material, zIndex,
              clampToGround: true,
              classificationType: Cesium.ClassificationType.TERRAIN, // 屋根に乗せない
            },
          })
        );
      if (main) {
        const blue = css('#0b4f8a');
        if (other) line(other.coords, 4, css('#5d6b75'), 1);
        if (straight) line(main.coords, 4, new Cesium.PolylineDashMaterialProperty({ color: blue }), 2);
        else if (main.flood?.parts) for (const p of main.flood.parts) line(p.coords, 7, p.wet ? css('#e36209') : blue, 2);
        else line(main.coords, 7, blue, 2);
        if (!keepView) {
          const all = [...main.coords, ...(other?.coords ?? [])];
          const lons = all.map((c) => c[0]);
          const lats = all.map((c) => c[1]);
          const [w, e, so, n] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
          look((w + e) / 2, (so + n) / 2, Math.max(700, Math.max(e - w, n - so) * 111320 * 2.2));
        }
      }
      redraw();
    },
  };
}
