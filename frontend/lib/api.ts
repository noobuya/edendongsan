import type {
  BlogDetail,
  BlogPost,
  BlogSummary,
  ChangeOrder,
  ComparisonBoard,
  ConstructionIntentResult,
  CreateJobParams,
  EstimateBreakdown,
  JobStatusResponse,
  JournalEntry,
  LineItem,
  MappedRegion,
  PanelItem,
  PaymentStatus,
  PortfolioEntry,
  PricingField,
  Proposal,
  ProposalFeedbackAction,
  ProposalFeedbackTarget,
  ProposalPublic,
  QuoteSummary,
  RoiComparison,
  SharedEstimate,
  SubstrateChecklist,
  WorkPhoto,
  WorkPhotoStage,
} from "@/types";
import type { Pt } from "@/lib/maskShapes";

// APK(Capacitor)로 실행될 때는 기기에게 "localhost"가 곧 기기 자신이라 백엔드에
// 닿지 않는다 — .env(.local)의 NEXT_PUBLIC_API_URL로 ngrok 등 외부에서 접근 가능한
// 주소를 넣어줘야 한다. 이 파일의 모든 API 호출이 이 상수 하나만 거치므로,
// 여기 한 곳만 맞으면 앱 전체가 맞다.
// [브라우저(PC·폰)로 열 때는 주소를 고정하지 않는다]
// 예전에는 어디서 열든 NEXT_PUBLIC_API_URL(ngrok 주소) 하나만 봤다. 그러면 그 ngrok 터널이
// 꺼져 있거나 다른 프로그램이 같은 무료 고정 도메인을 가져가는 순간, 같은 PC의 localhost:3000
// 화면도 "서버에 연결되지 않았습니다"가 된다(실제로 그렇게 끊겼다).
// 일반 브라우저에서는 빈 문자열(같은 주소)로 호출하고, 그 요청은 next.config.mjs의 rewrites가
// 백엔드(8000)로 넘긴다. 삼성 인터넷처럼 ngrok 주소로 열어도 화면을 준 그 주소가 곧
// 백엔드 통로라 그대로 맞는다. APK(Capacitor)만 기기에서 PC를 볼 수 없으므로 환경변수 주소를 쓴다.
function computeApiBase(): string {
  const fromEnv = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
  if (typeof window === "undefined") return fromEnv;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return fromEnv;
  return "";
}
const API_BASE = computeApiBase();
// API_BASE가 빈 문자열(같은 주소)이면 new URL()에 기준 주소가 필요하다.
const urlBase = () => (typeof window === "undefined" ? "http://localhost" : window.location.href);

// ngrok 무료 플랜은 브라우저(WebView 포함) User-Agent로 오는 요청에 실제 응답 대신
// "방문 경고" HTML 페이지를 200 OK로 얹어 돌려준다 — 이 헤더가 없으면 폰 앱에서
// fetch().json() 파싱이 조용히 실패한다. ngrok을 쓰지 않는 배포에서는 그냥 무시되는
// 무해한 헤더이므로 모든 요청에 기본으로 붙인다.
const NGROK_SKIP_HEADER = { "ngrok-skip-browser-warning": "true" };

async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, headers: { ...NGROK_SKIP_HEADER, ...init.headers } });
  } catch {
    // fetch가 던지는 기본 오류는 "Failed to fetch" 한 줄뿐이라, 폰에서 무엇이
    // 잘못됐는지 알 길이 없다. 어디에 연결하려다 실패했는지를 그대로 보여준다.
    throw new Error(
      `서버에 연결하지 못했습니다.\n(${API_BASE})\n` +
        "PC의 백엔드와 ngrok이 켜져 있는지, 휴대폰이 인터넷에 연결돼 있는지 확인해주세요."
    );
  }
}

/** 캔버스가 만든 dataURL 마스크를 그대로 업로드할 수 있는 파일(Blob)로 바꾼다. */
function dataUrlToBlob(dataUrl: string): Blob {
  const [header, encoded] = dataUrl.split(",");
  const mime = header.match(/data:([^;]+)/)?.[1] ?? "image/png";
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function panelItemsPayload(items: PanelItem[]) {
  return items.map((i) => ({
    width_mm: i.widthMm,
    height_mm: i.heightMm,
    count: i.count,
    door_type: i.doorType ?? "flat",
  }));
}

/** 말(받아쓰기)이나 텍스트로 설명한 시공 범위를 서버가 항목·초안 치수로 바꿔
 *  돌려준다. 사진이 아직 없어도, 인증 없이도 부를 수 있는 가벼운 호출이다. */
export async function parseConstructionIntent(text: string): Promise<ConstructionIntentResult> {
  const res = await apiFetch(`${API_BASE}/api/jobs/intent`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "말씀하신 내용을 이해하지 못했습니다."));
  return res.json();
}

export async function createJob(
  params: CreateJobParams
): Promise<{ job_id: string; status: string }> {
  const { selectedItems, options } = params;

  // 견본 사진이 있는 영역만 순서대로 번호를 매긴다 — masks와 별개의 목록이라
  // 아래 form.append("swatches", ...) 루프와 같은 순서를 써야 서버가 올바른
  // swatch_index로 짝지을 수 있다. 영역 배열 안의 위치(mask_index)를 키로 써서
  // 같은 region 객체를 두 번 찾는 일 없이 바로 연결한다.
  const swatchIndexByRegionIndex = new Map<number, number>();
  params.manualRegions.forEach((r, index) => {
    if (r.swatchImageDataUrl) swatchIndexByRegionIndex.set(index, swatchIndexByRegionIndex.size);
  });

  const payload = {
    customer_name: params.customerName,
    selected_items: selectedItems,
    illustration_text: params.illustrationText,
    illustration_description: params.illustrationDescription,
    render_mode: params.renderMode,
    auto_description: params.autoDescription,
    // 수동 모드에서 칠한 영역들의 "설명"만 여기 담는다. 마스크 이미지는 base64로
    // 부풀려 JSON에 넣지 않고 아래에서 파일 파트로 따로 붙인다 — 영역이 늘어날수록
    // base64는 원본보다 33% 커지고 파싱도 느려진다. 견본 사진도 같은 이유로
    // swatch_index(아래 swatchIndexOf)로만 가리킨다.
    manual_regions: params.manualRegions.map((r, index) => ({
      mask_index: index,
      category: r.category,
      option: r.option,
      option_label: r.optionLabel,
      task_type: r.taskType,
      prompt: r.prompt,
      custom_design: r.customDesign ?? "",
      door_material: r.doorMaterial ?? "wood",
      swatch_index: swatchIndexByRegionIndex.get(index) ?? null,
    })),
    options: {
      film: selectedItems.includes("film")
        ? {
            pattern_id: options.film.patternId,
            unit_price_per_m: options.film.unitPricePerM,
            needs_primer: options.film.needsPrimer,
            upper_cabinets: panelItemsPayload(options.film.upperCabinets),
            lower_cabinets: panelItemsPayload(options.film.lowerCabinets),
            island_tables: panelItemsPayload(options.film.islandTables),
            doors: panelItemsPayload(options.film.doors),
            doorframes: panelItemsPayload(options.film.doorframes),
            molding_length_m: options.film.moldingLengthM,
            fridge_cabinets: panelItemsPayload(options.film.fridgeCabinets),
            pantry_cabinets: panelItemsPayload(options.film.pantryCabinets),
            shoe_cabinets: panelItemsPayload(options.film.shoeCabinets),
            lower_cabinets_pattern_id: options.film.lowerCabinetsPatternId ?? null,
            lower_cabinets_unit_price_per_m: options.film.lowerCabinetsUnitPricePerM ?? null,
          }
        : undefined,
      sash: selectedItems.includes("sash")
        ? {
            pattern_id: options.sash.patternId,
            unit_price_per_m: options.sash.unitPricePerM,
            needs_primer: options.sash.needsPrimer,
            frames: panelItemsPayload(options.sash.frames),
            silicone_recoat: options.sash.siliconeRecoat,
          }
        : undefined,
      door_frame: selectedItems.includes("door_frame")
        ? {
            pattern_id: options.door_frame.patternId,
            unit_price_per_m: options.door_frame.unitPricePerM,
            needs_primer: options.door_frame.needsPrimer,
            doors: panelItemsPayload(options.door_frame.doors),
            doorframes: panelItemsPayload(options.door_frame.doorframes),
            fire_doors: options.door_frame.fireDoors.map((d) => ({ sides: d.sides, count: d.count })),
            silicone_recoat: options.door_frame.siliconeRecoat,
          }
        : undefined,
      wall_film: selectedItems.includes("wall_film")
        ? {
            pattern_id: options.wall_film.patternId,
            unit_price_per_m: options.wall_film.unitPricePerM,
            needs_primer: options.wall_film.needsPrimer,
            walls: panelItemsPayload(options.wall_film.walls),
            silicone_recoat: options.wall_film.siliconeRecoat,
          }
        : undefined,
      wardrobe: selectedItems.includes("wardrobe")
        ? {
            pattern_id: options.wardrobe.patternId,
            unit_price_per_m: options.wardrobe.unitPricePerM,
            needs_primer: options.wardrobe.needsPrimer,
            doors: panelItemsPayload(options.wardrobe.doors),
            bodies: panelItemsPayload(options.wardrobe.bodies),
          }
        : undefined,
      mesh_screen: selectedItems.includes("mesh_screen")
        ? {
            mesh_type: options.mesh_screen.meshType,
            screens: panelItemsPayload(options.mesh_screen.screens),
            replace_frame: options.mesh_screen.replaceFrame,
          }
        : undefined,
      toilet: selectedItems.includes("toilet")
        ? {
            spec: options.toilet.spec,
            count: options.toilet.count,
            remove_existing: options.toilet.removeExisting,
            replace_supply_line: options.toilet.replaceSupplyLine,
          }
        : undefined,
      glass: selectedItems.includes("glass")
        ? {
            work_type: options.glass.workType,
            tint_type: options.glass.tintType,
            panels: panelItemsPayload(options.glass.panels),
          }
        : undefined,
      illustration: selectedItems.includes("illustration")
        ? { count: options.illustration.count }
        : undefined,
      lighting: selectedItems.includes("lighting")
        ? {
            inch: options.lighting.inch,
            light_count: options.lighting.lightCount,
            wiring_extension_m: options.lighting.wiringExtensionM,
          }
        : undefined,
      fan: selectedItems.includes("fan")
        ? {
            fan_count: options.fan.fanCount,
            fan_color: options.fan.fanColor,
            ceiling_material: options.fan.ceilingMaterial,
            reinforcement_area_m2: options.fan.reinforcementAreaM2,
            ceiling_height_m: options.fan.ceilingHeightM,
          }
        : undefined,
      sink: selectedItems.includes("sink")
        ? {
            spec: options.sink.spec,
            faucet_type: options.sink.faucetType,
            drain_type: options.sink.drainType,
          }
        : undefined,
      furniture: selectedItems.includes("furniture")
        ? {
            pattern_id: options.furniture.patternId,
            needs_primer: options.furniture.needsPrimer,
            chairs: options.furniture.chairs,
            desks: options.furniture.desks,
            bookshelves: options.furniture.bookshelves,
            drawer_cabinets: options.furniture.drawerCabinets,
            display_cabinets: options.furniture.displayCabinets,
          }
        : undefined,
    },
  };

  // 원본 사진 1장 + 영역별 마스크 N장 + 설명(JSON)을 한 번의 multipart 요청으로
  // 함께 보낸다. 사진과 마스크가 같은 요청 안에 있어야 서버가 짝을 잃지 않는다.
  const form = new FormData();
  form.append("photo", params.photo);
  form.append("payload", JSON.stringify(payload));
  for (const [index, region] of params.manualRegions.entries()) {
    form.append("masks", dataUrlToBlob(region.maskDataUrl), `mask_${index}.png`);
    if (region.swatchImageDataUrl) {
      form.append("swatches", dataUrlToBlob(region.swatchImageDataUrl), `swatch_${index}.jpg`);
    }
  }
  // 시공 항목(StepItems) 화면의 "컬러/패턴" 칸에서 찍어 올린 견본 사진 — 카테고리당
  // 최대 한 장이라 위 manualRegions의 인덱스 방식과 달리 고정된 필드 이름으로 보낸다
  // (backend/app/routers/upload.py의 swatch_film 등과 이름을 맞춰야 한다).
  const itemSwatches: [string, string | undefined][] = [
    ["swatch_film", options.film.swatchImageDataUrl],
    ["swatch_door_frame", options.door_frame.swatchImageDataUrl],
    ["swatch_wall_film", options.wall_film.swatchImageDataUrl],
    ["swatch_sash", options.sash.swatchImageDataUrl],
    ["swatch_furniture", options.furniture.swatchImageDataUrl],
    ["swatch_wardrobe", options.wardrobe.swatchImageDataUrl],
  ];
  for (const [field, dataUrl] of itemSwatches) {
    if (dataUrl) form.append(field, dataUrlToBlob(dataUrl), `${field}.jpg`);
  }

  const res = await apiFetch(`${API_BASE}/api/jobs`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(params.ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "업로드에 실패했습니다."));
  return res.json();
}

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body.detail === "string") return body.detail;
    if (Array.isArray(body.detail)) {
      // FastAPI 검증 오류(pydantic ValidationError) 목록 형태
      return body.detail.map((d: { msg?: string }) => d.msg).filter(Boolean).join(", ") || fallback;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export async function getJobStatus(jobId: string): Promise<JobStatusResponse> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "작업 조회에 실패했습니다."));
  return res.json();
}

export async function requestInpaint(
  jobId: string,
  regionId: string,
  patternId: string,
  grainHorizontal = true
): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/inpaint`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ region_id: regionId, pattern_id: patternId, grain_horizontal: grainHorizontal }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "AI 편집 요청에 실패했습니다."));
}

/** 손그림 화면에서 "꾹 눌러 AI가 물체를 찾아준다"를 쓰기 전에 사진 한 장으로
 *  연다. 이 호출만으로는 AI(SAM)가 돌지 않는다 — 실제로 한 번이라도 꾹 눌러야
 *  (segmentPoint) 비용이 든다. 그릴 사진이 바뀔 때마다(새 사진 촬영 등) 다시
 *  열어야 한다. */
export async function createMaskSession(photo: Blob): Promise<string> {
  const form = new FormData();
  form.append("photo", photo, "photo.jpg");
  const res = await apiFetch(`${API_BASE}/api/manual-mask/session`, { method: "POST", body: form });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "AI 물체 인식 준비에 실패했습니다."));
  const data = await res.json();
  return data.session_id as string;
}

/** 꾹 누른 자리(사진 원본 픽셀 좌표)의 물체 윤곽을 AI에게 받아온다. 같은
 *  세션의 두 번째 호출부터는 서버가 캐시된 후보로 즉시 답해 비용이 들지
 *  않는다(manual_mask.py 주석 참고). */
/** 꾹 누른 자리의 물체 윤곽을 받는다. 물체가 여러 조각이면 큰 것부터 여러 다각형. */
export async function segmentPoint(sessionId: string, point: Pt): Promise<Pt[][]> {
  const res = await apiFetch(`${API_BASE}/api/manual-mask/session/${sessionId}/point`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(point),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "이 자리에서 물체를 찾지 못했어요."));
  const data = await res.json();
  return (data.polygons as Pt[][] | undefined) ?? (data.points ? [data.points as Pt[]] : []);
}

/** 손그림(올가미)으로 대충 칠한 영역을 AI가 실제 물체 테두리로 다듬어 돌려준다.
 *  돌려받은 다각형들은 손그림을 "교체"하는 용도다 — 벽·옆 가구로 번진 부분이
 *  빠지고 물체 테두리에 딱 맞게 정리된다(백엔드 manual_mask.snap_to_object 주석).
 *  못 찾으면 null — 호출부는 원래 손그림 그대로 쓰면 된다. maskDataUrl은
 *  사진 원본 해상도로 구운 흑백 PNG(흰색 = 손으로 채운 자리), press는 꾹 누른 자리. */
export async function snapBrushToObjects(sessionId: string, maskDataUrl: string, press?: Pt): Promise<Pt[][] | null> {
  const form = new FormData();
  form.append("mask", dataUrlToBlob(maskDataUrl), "mask.png");
  if (press) {
    form.append("x", String(press.x));
    form.append("y", String(press.y));
  }
  const res = await apiFetch(`${API_BASE}/api/manual-mask/session/${sessionId}/snap`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) return null; // AI 보정은 "있으면 좋은" 기능 — 실패해도 손그림 자체는 그대로 쓴다.
  const data = await res.json();
  const polygons = (data.polygons as Pt[][] | undefined) ?? (data.points ? [data.points as Pt[]] : null);
  return polygons && polygons.length > 0 ? polygons : null;
}

/** 현장에서 고객이 그린 서명을 저장한다. 다른 현장 기록처럼 인증이 필요 없다
 *  (job_id를 아는 그 화면 — 사장님이 보여주고 있는 바로 그 폰 — 에서만 가능). */
export async function signJob(jobId: string, imageDataUrl: string): Promise<JobStatusResponse> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/signature`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: imageDataUrl }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "서명 저장에 실패했습니다."));
  return res.json();
}

/** 시공 현장 조건(온도·하지 점검)을 기록한다. 서명과 달리 작업 중 수시로
 *  다시 저장할 수 있다(법적 합의가 아니라 품질관리 기록이라서). */
export async function saveSiteConditions(
  jobId: string,
  temperatureC: number | null,
  checklist: SubstrateChecklist
): Promise<JobStatusResponse> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/site_conditions`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ temperature_c: temperatureC, checklist }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "현장 조건 저장에 실패했습니다."));
  return res.json();
}

/** 서명을 다시 받아야 할 때 지운다 — 사장님 전용. */
export async function clearJobSignature(jobId: string, ownerToken: string): Promise<JobStatusResponse> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/signature`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "서명 삭제에 실패했습니다."));
  return res.json();
}

/** 사장님 기기의 FCM 토큰을 등록한다 — 제안서 열람 알림용. */
export async function registerOwnerPushToken(ownerToken: string, token: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/push/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "푸시 토큰 등록에 실패했습니다."));
}

/** 사장님 기기일 때만 관리자 토큰 헤더를 붙인다(학생 기기는 헤더 없이 보낸다). */
function ownerHeaders(token?: string | null): Record<string, string> {
  return token ? { "X-Admin-Token": token } : {};
}

export async function requestIllustration(
  jobId: string,
  text: string,
  description: string,
  ownerToken?: string | null
): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/illustration`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify({ text, description }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "일러스트 생성 요청에 실패했습니다."));
}

/** 결과 사진 위에서 직접 편집한(구역 나누기/크기·색 조절) 합성 결과를 시공 후
 *  사진으로 확정한다. AI 호출 없이 브라우저에서 만든 이미지를 그대로 올린다. */
export async function saveEditedImage(jobId: string, blob: Blob): Promise<{ rendered_image_url: string }> {
  const form = new FormData();
  form.append("image", blob, "edited.png");
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/edited_image`, { method: "POST", body: form });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "편집 결과 저장에 실패했습니다."));
  return res.json();
}

/** 서버가 켜져 있는지만 확인하는 공개 핑. 인증이 필요 없다. */
export async function checkServerHealth(): Promise<boolean> {
  try {
    const res = await apiFetch(`${API_BASE}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}

/* ---- 첫 화면 배치 편집(components/LayoutEdit.tsx, Movable.tsx) ---- */
export interface LayoutAdjustment {
  dx: number;
  dy: number;
  scale_x: number;
  scale_y: number;
  opacity: number;
}

/** 요소별 위치·크기 보정값 — 누구나 조회할 수 있다(이 값대로 그려야 손님 기기에도
 *  사장님이 맞춘 배치가 똑같이 보인다). */
export async function getLayout(): Promise<Record<string, LayoutAdjustment>> {
  const res = await apiFetch(`${API_BASE}/api/layout`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "배치 정보를 불러오지 못했습니다."));
  const data = await res.json();
  return data.elements;
}

export async function saveLayoutElement(
  elementId: string,
  adjustment: LayoutAdjustment,
  ownerToken: string
): Promise<Record<string, LayoutAdjustment>> {
  const res = await apiFetch(`${API_BASE}/api/layout/${encodeURIComponent(elementId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify(adjustment),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "배치를 저장하지 못했습니다."));
  const data = await res.json();
  return data.elements;
}

export async function resetLayoutElement(
  elementId: string,
  ownerToken: string
): Promise<Record<string, LayoutAdjustment>> {
  const res = await apiFetch(`${API_BASE}/api/layout/${encodeURIComponent(elementId)}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "배치를 되돌리지 못했습니다."));
  const data = await res.json();
  return data.elements;
}

/* ---- 업체 로고·명함(/admin/brand) ---- */
export interface BrandAssets {
  logo: string | null;
  card: string | null;
  /** 앱 첫 화면·견적 화면 맨 위의 대표 사진. 올린 적 없으면 null(이때는 코드에
   *  미리 넣어둔 기본 사진으로 대체된다 — BrandHero.tsx 참고). */
  hero: string | null;
}

/** 로고·명함·대표 사진 주소를 돌려준다 — 올려둔 적 없으면 null. 공개 핑이라 인증이 필요 없다. */
export async function getBrandAssets(): Promise<BrandAssets> {
  const res = await apiFetch(`${API_BASE}/api/brand`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "로고·명함 정보를 불러오지 못했습니다."));
  return res.json();
}

export async function uploadBrandImage(
  kind: "logo" | "card" | "hero",
  file: File,
  ownerToken: string
): Promise<BrandAssets> {
  const form = new FormData();
  form.append("image", file);
  const res = await apiFetch(`${API_BASE}/api/brand/${kind}`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "사진을 올리지 못했습니다."));
  return res.json();
}

/** AI로 대표 사진(배경)을 새로 만든다 — 지금 설정된 상호명·전화번호가 그 위에
 *  정확하게 얹힌 채로 hero 자리를 덮어쓴다(API 비용이 드는 작업이라 사장님이
 *  버튼을 눌러야만 실행된다). */
export async function generateHeroImage(ownerToken: string): Promise<BrandAssets> {
  const res = await apiFetch(`${API_BASE}/api/brand/hero/generate`, {
    method: "POST",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "AI 배경화면을 만들지 못했습니다."));
  return res.json();
}

/* ---- 실물 견본 사진(/admin/swatches) ----
 * [왜 — 2026-11-10 "견본품 사진을 다 찍어서 올리면 학습해서 보여줄 수 있어?"]
 * catalog.py/patternSwatches.ts의 색은 "공식 사이트가 hex를 공개 안 해 컬러명을
 * 보고 근사치로 잡은 값"이다. 사장님이 실물 샘플북을 찍어 올리면 그 사진을
 * 색 블록 대신 그대로 보여줘, 현장에서 고객에게 실제로 발주할 그 샘플을
 * 보여줄 수 있게 한다. */

/** 업로드된 품번만 {pattern_id: url}로 온다 — 없는 품번은 프론트가 approxHex
 *  색 블록으로 대체한다. 공개 핑이라 인증이 필요 없다(고객도 보게 되는 화면). */
export async function getSwatchPhotos(): Promise<Record<string, string>> {
  const res = await apiFetch(`${API_BASE}/api/swatch-photos`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "견본 사진 목록을 불러오지 못했습니다."));
  return res.json();
}

export async function uploadSwatchPhoto(patternId: string, file: File, ownerToken: string): Promise<Record<string, string>> {
  const form = new FormData();
  form.append("image", file);
  const res = await apiFetch(`${API_BASE}/api/swatch-photos/${patternId}`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "사진을 올리지 못했습니다."));
  return res.json();
}

export async function deleteSwatchPhoto(patternId: string, ownerToken: string): Promise<Record<string, string>> {
  const res = await apiFetch(`${API_BASE}/api/swatch-photos/${patternId}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "사진을 지우지 못했습니다."));
  return res.json();
}

/* ---- 실물 견본 "책자" 스캔(/admin/swatch-scan) ----
 * [왜 — 2026-11-10 "책자가 100장짜리, 업체별로 넣으면 300쪽"] 위 swatch-photos는
 * catalog.py의 고정 24개 품번 하나하나에 사진을 올리는 용도라 이 규모를 못
 * 감당한다. 이쪽은 쪽 사진 한 장(또는 여러 장)을 올리면 AI가 그 쪽 안의 품번
 * 칩들을 전부 찾아 자동으로 잘라 새 항목으로 쌓는, 완전히 별개의 동적 DB다. */
export interface SwatchScanEntry {
  id: string;
  brand: string;
  code: string;
  name: string;
  photo: string;
  source: string;
  status: "needs_review" | "confirmed";
  created_at: number;
}

export interface SwatchScanResult {
  found: SwatchScanEntry[];
  errors: string[];
  total: number;
}

/** 스캔된 품번 사진의 실제 URL — entry.photo(파일명)로 조립한다. */
export function swatchScanPhotoUrl(photoFilename: string): string {
  return `${API_BASE}/api/swatch-scan/photo/${photoFilename}`;
}

/** 지금까지 스캔된 전체 목록 — 공개 핑이라 인증이 필요 없다(고객도 보는 /colors가 씀). */
export async function getSwatchScans(): Promise<SwatchScanEntry[]> {
  const res = await apiFetch(`${API_BASE}/api/swatch-scan`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "견본 목록을 불러오지 못했습니다."));
  return res.json();
}

/** 쪽 사진 한 장 또는 여러 장(책자 전체도 한 번에)을 올려 스캔한다. */
export async function scanSwatchPages(brand: string, files: File[], ownerToken: string): Promise<SwatchScanResult> {
  const form = new FormData();
  files.forEach((file) => form.append("images", file));
  const res = await apiFetch(`${API_BASE}/api/swatch-scan/${encodeURIComponent(brand)}`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "스캔에 실패했습니다."));
  return res.json();
}

export async function updateSwatchScan(
  id: string,
  fields: { code?: string; name?: string; brand?: string },
  ownerToken: string
): Promise<SwatchScanEntry[]> {
  const res = await apiFetch(`${API_BASE}/api/swatch-scan/${id}`, {
    method: "PATCH",
    headers: { ...ownerHeaders(ownerToken), "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "수정하지 못했습니다."));
  return res.json();
}

export async function deleteSwatchScan(id: string, ownerToken: string): Promise<SwatchScanEntry[]> {
  const res = await apiFetch(`${API_BASE}/api/swatch-scan/${id}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "지우지 못했습니다."));
  return res.json();
}

/* ---- 업체 정보(상호명·전화번호 등, /admin/brand) ---- */
export interface BusinessInfo {
  business_name: string;
  phone: string;
  representative_name: string;
  service_area: string;
  service_area_short: string;
}

/** 지금 설정된 상호명·전화번호 등 — 공개 핑이라 인증이 필요 없다(앱 화면 어디서나
 *  이 값을 보여줘야 한다 — lib/businessInfo.ts 참고). */
export async function getBusinessInfo(): Promise<BusinessInfo> {
  const res = await apiFetch(`${API_BASE}/api/brand/business-info`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "업체 정보를 불러오지 못했습니다."));
  return res.json();
}

export async function saveBusinessInfo(values: Partial<BusinessInfo>, ownerToken: string): Promise<BusinessInfo> {
  const res = await apiFetch(`${API_BASE}/api/brand/business-info`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify(values),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "업체 정보를 저장하지 못했습니다."));
  return res.json();
}

// 견적서 목록·현장 사진·블로그 글은 고객 이름·금액이 들어 있는 사장님 전용 자료라
// 서버가 X-Admin-Token을 요구한다(routers/quotes.py).
export async function listQuotes(ownerToken: string, query = ""): Promise<QuoteSummary[]> {
  const url = new URL(`${API_BASE}/api/quotes`, urlBase());
  if (query) url.searchParams.set("q", query);
  const res = await apiFetch(url.toString(), { headers: ownerHeaders(ownerToken) });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "견적 목록 조회에 실패했습니다."));
  const data = await res.json();
  return data.quotes;
}

export async function updatePaymentStatus(
  jobId: string,
  paymentStatus: PaymentStatus,
  ownerToken: string,
): Promise<QuoteSummary> {
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/payment-status`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify({ payment_status: paymentStatus }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "결제 상태를 바꾸지 못했습니다."));
  return res.json();
}

/** 고객과 협의한 최종 금액(부가세 포함 총액)으로 견적을 직접 바꾼다. */
export async function adjustQuoteTotal(
  jobId: string,
  totalCost: number,
  note: string,
  ownerToken: string
): Promise<EstimateBreakdown> {
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/adjust-total`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify({ total_cost: totalCost, note }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "금액을 수정하지 못했습니다."));
  return res.json();
}

/* ---- 자동 정산 및 수익 통계(/admin/finance) ---- */
export interface FinanceMonthRow {
  month: string;
  revenue: number;
  net_profit: number;
}
export interface FinanceSummary {
  month: string;
  revenue: number;
  material_cost: number;
  labor_cost: number;
  net_profit: number;
  outstanding_count: number;
  trend: FinanceMonthRow[];
}
export async function getFinanceSummary(month: string, ownerToken: string): Promise<FinanceSummary> {
  const res = await apiFetch(`${API_BASE}/api/finance/summary?month=${encodeURIComponent(month)}`, {
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "재무 요약을 불러오지 못했습니다."));
  return res.json();
}

/* ---- 가게부(장부, /admin/ledger) ---- */
export type LedgerEntryType = "income" | "expense";
export type LedgerSource = "quote" | "labor" | "manual";

export interface LedgerTransaction {
  id: string;
  date: string;
  type: LedgerEntryType;
  category: string;
  counterparty: string;
  amount: number;
  memo: string;
  source: LedgerSource;
  job_id: string | null;
}

export interface LedgerSummary {
  month: string;
  income_total: number;
  expense_total: number;
  net: number;
  transactions: LedgerTransaction[];
}

export interface LedgerEntry {
  id: string;
  date: string;
  type: LedgerEntryType;
  category: string;
  counterparty: string;
  amount: number;
  memo: string;
  created_at: number;
  updated_at: number;
}

export interface LedgerEntryInput {
  date: string;
  type: LedgerEntryType;
  category: string;
  counterparty: string;
  amount: number;
  memo: string;
}

export async function getLedgerSummary(month: string, ownerToken: string): Promise<LedgerSummary> {
  const res = await apiFetch(`${API_BASE}/api/ledger/summary?month=${encodeURIComponent(month)}`, {
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "가게부를 불러오지 못했습니다."));
  return res.json();
}

export async function createLedgerEntry(input: LedgerEntryInput, ownerToken: string): Promise<LedgerEntry> {
  const res = await apiFetch(`${API_BASE}/api/ledger/entries`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "항목을 추가하지 못했습니다."));
  return res.json();
}

export async function updateLedgerEntry(
  entryId: string,
  input: LedgerEntryInput,
  ownerToken: string
): Promise<LedgerEntry> {
  const res = await apiFetch(`${API_BASE}/api/ledger/entries/${entryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "항목을 수정하지 못했습니다."));
  return res.json();
}

export async function deleteLedgerEntry(entryId: string, ownerToken: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/ledger/entries/${entryId}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "항목을 삭제하지 못했습니다."));
}

/** 지난 기록을 한 번에 정리한다 — 매출(완료 견적)·인건비(현장 지원)는 수동
 *  입력과 다른 저장소라 영향받지 않고, 직접 입력한 수입/지출 항목만 지워진다.
 *  fromDate/toDate를 둘 다 생략하면 수동 항목 전체를 지운다. */
export async function deleteLedgerEntriesBulk(
  ownerToken: string,
  fromDate?: string,
  toDate?: string,
  includeQuotes = false
): Promise<{ deleted: number; deleted_quotes: number }> {
  const params = new URLSearchParams();
  if (fromDate) params.set("from_date", fromDate);
  if (toDate) params.set("to_date", toDate);
  if (includeQuotes) params.set("include_quotes", "true");
  const qs = params.toString();
  const res = await apiFetch(`${API_BASE}/api/ledger/entries${qs ? `?${qs}` : ""}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "일괄 삭제에 실패했습니다."));
  return res.json();
}

/** 가게부의 "매출" 거래 한 건(완료 견적 전체)을 지운다 — 테스트로 만든
 *  견적을 정리할 때 쓴다. 되돌릴 수 없다. */
export async function deleteLedgerQuote(jobId: string, ownerToken: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/ledger/quotes/${jobId}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "견적을 삭제하지 못했습니다."));
}

export async function uploadWorkPhoto(
  jobId: string,
  file: File,
  stage: WorkPhotoStage,
  caption: string,
  ownerToken: string
): Promise<WorkPhoto> {
  const form = new FormData();
  form.append("photo", file);
  form.append("stage", stage);
  form.append("caption", caption);
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/photos`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "현장 사진 업로드에 실패했습니다."));
  return res.json();
}

/** 현장 돌발 변수(밑작업 추가 등)를 사진+금액으로 기록한다. 사장님 전용. */
export async function createChangeOrder(
  jobId: string,
  file: File,
  description: string,
  amount: number,
  ownerToken: string
): Promise<ChangeOrder> {
  const form = new FormData();
  form.append("photo", file);
  form.append("description", description);
  form.append("amount", String(amount));
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/change-orders`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "추가 시공 등록에 실패했습니다."));
  return res.json();
}

/** 고객이 추가 시공 건에 원격으로(카톡 링크를 열어 본인 폰에서) 서명한다.
 *  signJob과 같은 이유로 인증이 필요 없다. */
export async function signChangeOrder(
  jobId: string,
  changeOrderId: string,
  imageDataUrl: string
): Promise<JobStatusResponse> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/change-orders/${changeOrderId}/signature`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: imageDataUrl }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "서명 저장에 실패했습니다."));
  return res.json();
}

export async function deleteWorkPhoto(jobId: string, photoId: string, ownerToken: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/photos/${photoId}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "사진 삭제에 실패했습니다."));
}

export async function generateBlogPost(jobId: string, ownerToken: string): Promise<BlogPost> {
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/blog`, {
    method: "POST",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "블로그 글 생성에 실패했습니다."));
  return res.json();
}

export async function listBlogPosts(query = ""): Promise<BlogSummary[]> {
  const url = new URL(`${API_BASE}/api/blog`, urlBase());
  if (query) url.searchParams.set("q", query);
  const res = await apiFetch(url.toString());
  if (!res.ok) throw new Error(await extractErrorMessage(res, "블로그 목록 조회에 실패했습니다."));
  const data = await res.json();
  return data.posts;
}

/** 현장 사진으로 블로그 홍보 영상(MP4)을 만든다 — 서버에서 20~40초 걸린다. */
export async function createBlogVideo(jobId: string, ownerToken: string): Promise<string> {
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/blog/video`, {
    method: "POST",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "영상을 만들지 못했습니다."));
  const data = await res.json();
  return data.video_url as string;
}

export interface ComposeBlogParams {
  title: string;
  memo: string;
  siteName: string;
  stamp: boolean;
  makeVideo: boolean;
  before: Blob[];
  progress: Blob[];
  after: Blob[];
  video?: File | null;
}

/** 견적 없이 사진·영상·제목만으로 블로그 글을 만든다(백엔드 routers/blog_compose.py).
 *  AI가 글을 쓰는 동안 30~90초 걸리고, 영상은 그 뒤 서버에서 따로 준비된다. */
export async function composeBlog(
  params: ComposeBlogParams,
  ownerToken: string
): Promise<{ job_id: string; warning?: string }> {
  const form = new FormData();
  form.append("title", params.title);
  form.append("memo", params.memo);
  form.append("site_name", params.siteName);
  form.append("stamp", String(params.stamp));
  form.append("make_video", String(params.makeVideo));
  params.before.forEach((b, i) => form.append("before", b, `before_${i + 1}.jpg`));
  params.progress.forEach((b, i) => form.append("progress", b, `progress_${i + 1}.jpg`));
  params.after.forEach((b, i) => form.append("after", b, `after_${i + 1}.jpg`));
  if (params.video) form.append("video", params.video, params.video.name);
  const res = await apiFetch(`${API_BASE}/api/blog/compose`, {
    method: "POST",
    headers: ownerHeaders(ownerToken),
    body: form,
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "블로그를 만들지 못했습니다."));
  return res.json();
}

/** 네이버 블로그용 업체 배너 이미지(앱 블로그의 상호 표시·전화 상담 배너와 같은 모양). */
export function brandBannerUrl(variant: "top" | "bottom"): string {
  return `/api/blog/brand/${variant}`;
}

/** i번째 시공 전/후 짝의 "밀어 보기" 움짤(GIF) 주소 — 네이버에 슬라이더 대신 올린다. */
export function compareGifUrl(jobId: string, index: number): string {
  return `${API_BASE}/api/blog/${jobId}/compare/${index}`;
}

export async function getBlogDetail(jobId: string): Promise<BlogDetail> {
  const res = await apiFetch(`${API_BASE}/api/blog/${jobId}`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "블로그 글을 찾을 수 없습니다."));
  return res.json();
}

export async function deleteBlogPost(jobId: string, ownerToken: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/quotes/${jobId}/blog`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "블로그 글 삭제에 실패했습니다."));
}

/** AI 제안서(고객 발송용 상세페이지) — /blog(SEO 공개 목록)와 분리된, 고객 1명에게
 *  보내는 비공개 공유 링크. 생성·피드백·발행은 사장님 전용(X-Admin-Token). */
export async function createProposal(photo: File, jobId: string | undefined, ownerToken: string): Promise<Proposal> {
  const form = new FormData();
  form.append("photo", photo);
  if (jobId) form.append("job_id", jobId);
  const res = await apiFetch(`${API_BASE}/api/proposals`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "제안서 생성에 실패했습니다."));
  return res.json();
}

export async function listProposals(ownerToken: string): Promise<Proposal[]> {
  const res = await apiFetch(`${API_BASE}/api/proposals`, { headers: ownerHeaders(ownerToken) });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "제안서 목록을 불러오지 못했습니다."));
  const data = await res.json();
  return data.proposals;
}

export async function getProposal(id: string, ownerToken: string): Promise<Proposal> {
  const res = await apiFetch(`${API_BASE}/api/proposals/${id}`, { headers: ownerHeaders(ownerToken) });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "제안서를 찾을 수 없습니다."));
  return res.json();
}

export async function sendProposalFeedback(
  id: string,
  target: ProposalFeedbackTarget,
  action: ProposalFeedbackAction,
  ownerToken: string,
  note = ""
): Promise<Proposal> {
  const res = await apiFetch(`${API_BASE}/api/proposals/${id}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify({ target, action, note }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "다시 만들지 못했습니다."));
  return res.json();
}

export async function publishProposal(id: string, ownerToken: string): Promise<Proposal> {
  const res = await apiFetch(`${API_BASE}/api/proposals/${id}/publish`, {
    method: "POST",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "발행에 실패했습니다."));
  return res.json();
}

export async function deleteProposal(id: string, ownerToken: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/proposals/${id}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "제안서 삭제에 실패했습니다."));
}

export async function getProposalPublic(id: string): Promise<ProposalPublic> {
  const res = await apiFetch(`${API_BASE}/api/proposals/${id}/public`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "제안서를 찾을 수 없습니다."));
  return res.json();
}

/** AI 가상시공 비교판(/compare) — 시공전 사진(부위별) + 외부 AI(Gemini 등)로
 *  미리 만든 시공후 옵션 사진들을 한 장의 제안서 이미지로 합성한다. 생성·발행은
 *  사장님 전용(X-Admin-Token), 공개 조회(getComparisonBoardPublic)와 비교 영상
 *  (comparisonVideoUrl)만 인증 없이 열린다(board_id+사진 id를 알아야 접근 가능). */
export interface ComparisonOptionInput {
  label: string;
  caption: string;
  price_note: string;
  film_name: string;
}
export interface ComparisonAreaInput {
  label: string;
  options: ComparisonOptionInput[];
}

export async function createComparisonBoard(
  title: string,
  priceNote: string,
  layout: ComparisonAreaInput[],
  photos: File[],
  ownerToken: string
): Promise<ComparisonBoard> {
  const form = new FormData();
  form.append("title", title);
  form.append("price_note", priceNote);
  form.append("layout", JSON.stringify(layout));
  photos.forEach((p) => form.append("photos", p));
  const res = await apiFetch(`${API_BASE}/api/comparison`, {
    method: "POST",
    body: form,
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "비교판 생성에 실패했습니다."));
  return res.json();
}

export async function publishComparisonBoard(id: string, ownerToken: string): Promise<ComparisonBoard> {
  const res = await apiFetch(`${API_BASE}/api/comparison/${id}/publish`, {
    method: "POST",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "발행에 실패했습니다."));
  return res.json();
}

export async function getComparisonBoard(id: string, ownerToken: string): Promise<ComparisonBoard> {
  const res = await apiFetch(`${API_BASE}/api/comparison/${id}`, { headers: ownerHeaders(ownerToken) });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "비교판을 찾을 수 없습니다."));
  return res.json();
}

export async function listComparisonBoards(ownerToken: string): Promise<ComparisonBoard[]> {
  const res = await apiFetch(`${API_BASE}/api/comparison`, { headers: ownerHeaders(ownerToken) });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "비교판 목록을 불러오지 못했습니다."));
  const data = await res.json();
  return data.boards;
}

export async function deleteComparisonBoard(id: string, ownerToken: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/api/comparison/${id}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "비교판 삭제에 실패했습니다."));
}

export async function getComparisonBoardPublic(id: string): Promise<ComparisonBoard> {
  const res = await apiFetch(`${API_BASE}/api/comparison/${id}/public`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "비교판을 찾을 수 없습니다."));
  return res.json();
}

export function comparisonVideoUrl(boardId: string, before: string, after: string, fmt: "gif" | "mp4" = "gif"): string {
  return `${API_BASE}/api/comparison/${boardId}/video?before=${encodeURIComponent(before)}&after=${encodeURIComponent(after)}&fmt=${fmt}`;
}

/** 서명 완료된 시공 건 쇼케이스 — 인증 없이 누구나 볼 수 있는 공개 목록. */
export async function listPortfolio(): Promise<PortfolioEntry[]> {
  const res = await apiFetch(`${API_BASE}/api/portfolio`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "포트폴리오를 불러오지 못했습니다."));
  const data = await res.json();
  return data.entries;
}

/** 단가(공임·재료비·요율) 설정 — 대한인테리어필름 배너를 길게 눌러 여는 화면에서 쓴다.
 *  사장님 기기에서만 보고 고칠 수 있어서 X-Admin-Token이 꼭 필요하다. */
export async function getPricing(ownerToken?: string | null): Promise<PricingField[]> {
  const res = await apiFetch(`${API_BASE}/api/pricing`, { headers: ownerHeaders(ownerToken) });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "단가를 불러오지 못했습니다."));
  const data = await res.json();
  return data.fields;
}

export async function savePricing(
  values: Record<string, number>,
  ownerToken?: string | null
): Promise<PricingField[]> {
  const res = await apiFetch(`${API_BASE}/api/pricing`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...ownerHeaders(ownerToken) },
    body: JSON.stringify({ values }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "단가 저장에 실패했습니다."));
  const data = await res.json();
  return data.fields;
}

export function resolveAssetUrl(path: string): string {
  return path.startsWith("http") ? path : `${API_BASE}${path}`;
}

/** 백엔드 이미지를 fetch로 받아 blob URL로 바꿔 돌려준다.
 *
 *  <img src="...">와 new Image()는 커스텀 헤더를 실어 보낼 방법이 없다. 그래서
 *  ngrok 무료 플랜이 위 NGROK_SKIP_HEADER 없는 이미지 요청에 사진 대신 "방문 경고"
 *  HTML(ERR_NGROK_6024)을 200 OK로 돌려주고, 그걸 이미지로 못 읽어 폰에서 사진이
 *  영영 안 뜬다(요청이 ngrok에서 막히니 백엔드 로그에도 안 남는다). fetch는 헤더를
 *  붙일 수 있으므로, 이미지도 fetch로 받아서 blob URL로 만들어 쓴다.
 *
 *  돌려준 URL은 다 쓴 뒤 호출한 쪽에서 URL.revokeObjectURL()로 해제해야 한다. */
export async function fetchAssetObjectUrl(path: string): Promise<string> {
  const res = await apiFetch(resolveAssetUrl(path));
  if (!res.ok) throw new Error(await extractErrorMessage(res, "이미지를 불러오지 못했습니다."));
  return URL.createObjectURL(await res.blob());
}

/** 백엔드 이미지를 Blob 그대로 받는다(fetchAssetObjectUrl과 같은 ngrok 헤더 이유) —
 *  navigator.share({ files })로 고객에게 바로 보내려면 object URL이 아니라 File이
 *  필요해서, 그 File을 만들 재료로 Blob을 돌려준다. */
export async function fetchAssetBlob(path: string): Promise<Blob> {
  const res = await apiFetch(resolveAssetUrl(path));
  if (!res.ok) throw new Error(await extractErrorMessage(res, "사진을 불러오지 못했습니다."));
  return res.blob();
}

/** 원본(before)·AI 시공결과(after)의 "밀어 보기" 비교 움짤(GIF, fmt=mp4면 영상)을
 *  Blob으로 받는다 — routers/jobs.py의 /{job_id}/compare를 그대로 호출한다. */
export async function fetchJobCompareBlob(jobId: string, fmt: "gif" | "mp4" = "gif"): Promise<Blob> {
  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/compare?fmt=${fmt}`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "시공 전후 비교 파일을 만들지 못했습니다."));
  return res.blob();
}

/** 개발용 — 폰 스크린샷 여러 장을 서버의 고정 경로(/home/ubuntu/latest_shot_1.*,
 *  _2.* ...)로 올린다(/shot 페이지, routers/dev_shot.py). 돌려주는 절대 경로들을
 *  클로드 코드에게 그대로 붙여넣으면 바로 Read할 수 있다. */
export async function uploadDevShots(files: File[]): Promise<{ paths: string[] }> {
  const form = new FormData();
  files.forEach((f) => form.append("files", f));
  const res = await apiFetch(`${API_BASE}/api/dev-shot`, { method: "POST", body: form });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "업로드에 실패했습니다."));
  return res.json();
}

/** 개발용 — 블로그 글 링크(네이버 블로그 등)를 서버가 대신 읽어 본문 텍스트를
 *  /home/ubuntu/latest_blog.txt로 저장한다. 네이버 블로그 주소는 서버가 자동으로
 *  모바일판(m.blog.naver.com)으로 바꿔서 읽는다(원래 주소는 본문이 iframe 안에
 *  있어 그대로 받으면 내용이 거의 안 잡힌다). */
export async function fetchDevBlog(url: string): Promise<{ path: string; title: string; preview: string }> {
  const res = await apiFetch(`${API_BASE}/api/dev-shot/blog`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "블로그 글을 불러오지 못했습니다."));
  return res.json();
}

/** 결과 사진 위에 다시 잡은 구역만 새로 렌더링한다(부분 재시뮬레이션).
 *
 *  마스크는 JSON에 base64로 싣지 않고 파일 파트로 따로 붙인다 — 처음 견적을 낼 때와
 *  같은 방식이다(createJob 주석 참고). 바탕 이미지는 서버가 들고 있는 "현재 시공 후
 *  사진"을 쓰므로 여기서 보낼 필요가 없다. */
export async function remaskJob(jobId: string, regions: MappedRegion[]): Promise<void> {
  // createJob과 같은 방식 — 견본 사진이 있는 영역만 순서대로 번호를 매겨
  // swatches 파트와 짝짓는다.
  const swatchIndexByRegionIndex = new Map<number, number>();
  regions.forEach((r, index) => {
    if (r.swatchImageDataUrl) swatchIndexByRegionIndex.set(index, swatchIndexByRegionIndex.size);
  });

  const form = new FormData();
  form.append(
    "payload",
    JSON.stringify({
      regions: regions.map((r, index) => ({
        mask_index: index,
        category: r.category,
        option: r.option,
        option_label: r.optionLabel,
        task_type: r.taskType,
        custom_design: r.customDesign ?? "",
        door_material: r.doorMaterial ?? "wood",
        swatch_index: swatchIndexByRegionIndex.get(index) ?? null,
      })),
    })
  );
  for (const [index, region] of regions.entries()) {
    form.append("masks", dataUrlToBlob(region.maskDataUrl), `remask_${index}.png`);
    if (region.swatchImageDataUrl) {
      form.append("swatches", dataUrlToBlob(region.swatchImageDataUrl), `swatch_${index}.jpg`);
    }
  }

  const res = await apiFetch(`${API_BASE}/api/jobs/${jobId}/remask`, { method: "POST", body: form });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "다시 적용에 실패했습니다."));
}

// ---- 빠른 견적(견적 계산기) ----
// 단가표는 백엔드가 /estimator 아래로 함께 서비스하는 견적 계산기(estimator_app/app.py)
// 한 곳에만 둔다. 화면에 같은 가격을 또 적어 두면 두 곳이 어긋난다.

export interface EstimatorItem {
  /** 목록에서 묶는 이름(필름 시공 / 전기·조명 / 설비). */
  group: string;
  label: string;
  icon: string;
  price: number;
  chip?: [string, string];
  design_type: string | null;
  film_meters: number;
  /** 있는 품목(문짝/몰딩/샷시류)만 영업 멘트 비교 기준으로 쓰인다. */
  replacement_cost_reference?: number;
}

export type DoorDesignType = "flat" | "pattern";

/** DOOR_SET 수량 전체에 같이 적용되는 크기/디자인 — 알판·무늬를 고르면 문 크기에
 *  비례해 할증이 자동으로 붙는다(estimator_app._door_set_surcharge 참고). */
export interface DoorDetail {
  design_type: DoorDesignType;
  width_mm?: number;
  height_mm?: number;
}

export interface EstimatorLine {
  code: string;
  label: string;
  icon: string;
  design_type: string | null;
  unit_price: number;
  surcharge_per_unit: number;
  qty: number;
  line_total: number;
  note: string;
  replacement_cost_reference: number | null;
}

export interface EstimatorDeposit {
  rate_percent: number;
  amount: number;
  note: string;
}

export interface EstimatorResult {
  breakdown: EstimatorLine[];
  total: number;
  /** 최소 출장비 보정 전 실제 산출 금액. 보정이 없었으면 total과 같다. */
  raw_total: number;
  min_callout_applied: boolean;
  min_callout_note: string;
  deposit: EstimatorDeposit;
  /** 문짝/몰딩/샷시류를 골랐을 때만 채워진다. 없으면 빈 문자열. */
  sales_pitch: string;
  roi_comparison: RoiComparison | null;
  /** 사장님 전용 — 고객 화면에 그리지 않는다. */
  margin_analysis: {
    film_meters: number;
    material_cost: number;
    material_ratio: number;
    labor_margin: number;
    labor_margin_ratio: number;
  };
}

export async function getEstimatorItems(): Promise<Record<string, EstimatorItem>> {
  const res = await apiFetch(`${API_BASE}/estimator/api/items`);
  if (!res.ok) throw new Error("품목 목록을 불러오지 못했습니다.");
  return res.json();
}

export async function calculateEstimator(
  selections: Record<string, number>,
  doorDetail?: DoorDetail,
  addons?: Record<string, string[]>
): Promise<EstimatorResult> {
  const res = await apiFetch(`${API_BASE}/estimator/api/calculate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ selections, door_detail: doorDetail, addons }),
  });
  if (!res.ok) throw new Error("견적 계산에 실패했습니다.");
  return res.json();
}

// 빠른 견적(estimator_app, Flask)의 원자재값·공임비 단가 설정. 메인 견적(AI 시뮬레이션)의
// /api/pricing과 같은 계약({fields}/{values})을 쓰므로 PricingSheet를 그대로 재사용한다.
export async function getEstimatorPricing(): Promise<PricingField[]> {
  const res = await apiFetch(`${API_BASE}/estimator/api/pricing`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "단가를 불러오지 못했습니다."));
  const data = await res.json();
  return data.fields;
}

export async function saveEstimatorPricing(values: Record<string, number>): Promise<PricingField[]> {
  const res = await apiFetch(`${API_BASE}/estimator/api/pricing`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ values }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "단가 저장에 실패했습니다."));
  const data = await res.json();
  return data.fields;
}

// ---- 자동화 작업(수강생 코드로 접근, 서버 대기열에서 1건씩 처리) ----

export interface AutomationField {
  key: string;
  label: string;
  type: "text" | "number" | "password" | "textarea";
  required: boolean;
  secret: boolean;
  placeholder: string;
}
export interface AutomationTask {
  id: string;
  title: string;
  description: string;
  fields: AutomationField[];
}
export interface AutomationJob {
  id: string;
  task: string;
  status: "queued" | "running" | "done" | "failed" | "canceled";
  position: number | null;
  log: string[];
  result: Record<string, unknown> | null;
  error: string | null;
  created: number;
  finished: number | null;
}

async function automationFetch<T>(path: string, code: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/automation${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Access-Code": code, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}

export const automationLogin = (code: string) =>
  automationFetch<{ name: string }>("/login", code, { method: "POST", body: JSON.stringify({ code }) });
/** 학생 가입(승인) 요청. 코드 없이 이름만 보내고, 받은 요청 번호로 승인 여부를 확인한다. */
export type AccessRequest = { id: string; status: "pending" | "approved" | "rejected"; name: string; code?: string };

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/automation${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}

export type SignupPayload = { name: string; birth: string; phone: string; consent: boolean };
export const automationRequestAccess = (payload: SignupPayload) =>
  requestJson<AccessRequest>("/requests", { method: "POST", body: JSON.stringify(payload) });
export const automationRequestStatus = (id: string) => requestJson<AccessRequest>(`/requests/${id}`);

export const automationTasks = (code: string) => automationFetch<AutomationTask[]>("/tasks", code);
export const automationJobs = (code: string) => automationFetch<AutomationJob[]>("/jobs", code);
export const automationCreate = (code: string, task: string, params: Record<string, string>) =>
  automationFetch<AutomationJob>("/jobs", code, { method: "POST", body: JSON.stringify({ task, params }) });
export const automationCancel = (code: string, id: string) =>
  automationFetch<{ ok: boolean }>(`/jobs/${id}`, code, { method: "DELETE" });

/** 수강생 피드백. 작업 한 건(job_id)에 대한 것이거나 일반 의견이다. */
export type FeedbackKind = "bug" | "improve" | "other";
export const automationSendFeedback = (
  code: string,
  payload: { kind: FeedbackKind; message: string; job_id?: string },
) => automationFetch<{ id: string }>("/feedback", code, { method: "POST", body: JSON.stringify(payload) });

/** 관리자 화면 전용: 수강생 코드 목록·추가·삭제. 토큰은 서버 .env의 ADMIN_TOKEN과 같아야 한다. */
export type AdminStudent = {
  name: string;
  code: string | null;
  source: string;
  created: string;
  birth?: string;
  phone?: string;
};

async function adminFetch<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/admin/students${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Admin-Token": token, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}

export const adminListStudents = (token: string) => adminFetch<AdminStudent[]>("", token);

/** 저장된 사장님 토큰이 아직 맞는지 서버에 물어본다.
 *  "rejected"는 토큰이 틀렸다는 뜻이고, "offline"은 서버에 닿지 못했다는 뜻이다(토큰은 지우지 않는다). */
export async function checkOwnerToken(token: string): Promise<"ok" | "rejected" | "offline"> {
  try {
    const res = await apiFetch(`${API_BASE}/api/admin/students`, { headers: { "X-Admin-Token": token } });
    if (res.ok) return "ok";
    return res.status === 401 || res.status === 403 ? "rejected" : "offline";
  } catch {
    return "offline";
  }
}

export type AdminRequest = {
  id: string;
  name: string;
  status: "pending" | "approved" | "rejected";
  created: string;
  birth?: string;
  phone?: string;
};
async function adminRequestFetch<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/admin/students/requests${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Admin-Token": token, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}
export const adminListRequests = (token: string) => adminRequestFetch<AdminRequest[]>("", token);
export const adminApproveRequest = (token: string, id: string, code: string) =>
  adminRequestFetch<{ ok: boolean; name: string; code: string }>(`/${id}/approve`, token, {
    method: "POST",
    body: JSON.stringify({ code }),
  });
export const adminRejectRequest = (token: string, id: string) =>
  adminRequestFetch<{ ok: boolean }>(`/${id}/reject`, token, { method: "POST" });
export const adminAddStudent = (token: string, name: string) =>
  adminFetch<AdminStudent>("", token, { method: "POST", body: JSON.stringify({ name }) });
export const adminRemoveStudent = (token: string, name: string) =>
  adminFetch<{ ok: boolean }>(`/${encodeURIComponent(name)}`, token, { method: "DELETE" });

/* 관리자 자동화 화면 (/admin/automation). 토큰은 X-Admin-Token으로 보낸다. */
export type FeedbackStatus = "received" | "reviewing" | "done" | "hold";
export interface AutomationFeedback {
  id: string;
  owner: string;
  kind: FeedbackKind;
  message: string;
  job_id: string | null;
  status: FeedbackStatus;
  admin_note: string;
  created: number;
  context: {
    task?: string;
    status?: AutomationJob["status"];
    error?: string | null;
    params?: Record<string, string>;
    log_tail?: string[];
    missing?: boolean;
  };
}
export interface AdminAutomationJob {
  id: string;
  owner: string;
  task: string;
  status: AutomationJob["status"];
  params: Record<string, string>;
  log: string[];
  error: string | null;
  created: number;
  finished: number | null;
}

async function adminAutomationFetch<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/admin/automation${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Admin-Token": token, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}

export const adminAutomationTasks = (token: string) => adminAutomationFetch<AutomationTask[]>("/tasks", token);
export const adminAutomationJobs = (token: string) => adminAutomationFetch<AdminAutomationJob[]>("/jobs", token);
export const adminAutomationFeedback = (token: string) =>
  adminAutomationFetch<AutomationFeedback[]>("/feedback", token);
export const adminAutomationUpdateFeedback = (token: string, id: string, status: FeedbackStatus, adminNote: string) =>
  adminAutomationFetch<AutomationFeedback>(`/feedback/${encodeURIComponent(id)}`, token, {
    method: "PATCH",
    body: JSON.stringify({ status, admin_note: adminNote }),
  });
export const adminAutomationRerun = (token: string, jobId: string, params: Record<string, string>) =>
  adminAutomationFetch<AutomationJob>(`/jobs/${encodeURIComponent(jobId)}/rerun`, token, {
    method: "POST",
    body: JSON.stringify({ params }),
  });

/* ---- 견적 공유 커뮤니티. 고객 정보가 없어 조회·등록에 인증이 필요 없다 ---- */
export const createSharedEstimate = (payload: {
  author: string;
  item_names: string[];
  line_items: LineItem[];
  total_cost: number;
  note: string;
}) =>
  apiFetch(`${API_BASE}/api/community/estimates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "공유에 실패했습니다."));
    return res.json() as Promise<SharedEstimate>;
  });
export const listSharedEstimates = (q = "") => {
  const url = new URL(`${API_BASE}/api/community/estimates`, urlBase());
  if (q) url.searchParams.set("q", q);
  return apiFetch(url.toString()).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "목록을 불러오지 못했습니다."));
    return res.json() as Promise<SharedEstimate[]>;
  });
};
export const getSharedEstimate = (id: string) =>
  apiFetch(`${API_BASE}/api/community/estimates/${encodeURIComponent(id)}`).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "공유된 견적을 찾을 수 없습니다."));
    return res.json() as Promise<SharedEstimate>;
  });
export const deleteSharedEstimate = (id: string, ownerToken: string) =>
  apiFetch(`${API_BASE}/api/community/estimates/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: ownerHeaders(ownerToken),
  }).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "삭제에 실패했습니다."));
  });

/* ---- 개인 작업 일지. X-Access-Code면 본인 글만, 사장님 토큰이면 전체(관리자용) ---- */
async function journalFetch<T>(path: string, code: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/journal${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Access-Code": code, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}
export const createJournalEntry = (code: string, title: string, content: string) =>
  journalFetch<JournalEntry>("", code, { method: "POST", body: JSON.stringify({ title, content }) });
export const listJournalEntries = (code: string) => journalFetch<JournalEntry[]>("", code);
export const getJournalEntry = (code: string, id: string) =>
  journalFetch<JournalEntry>(`/${encodeURIComponent(id)}`, code);
export const updateJournalEntry = (code: string, id: string, title: string, content: string) =>
  journalFetch<JournalEntry>(`/${encodeURIComponent(id)}`, code, {
    method: "PATCH",
    body: JSON.stringify({ title, content }),
  });
export const deleteJournalEntry = (code: string, id: string) =>
  journalFetch<{ ok: boolean }>(`/${encodeURIComponent(id)}`, code, { method: "DELETE" });
export const uploadJournalPhoto = (code: string, id: string, file: File, caption: string) => {
  const form = new FormData();
  form.append("photo", file);
  form.append("caption", caption);
  return apiFetch(`${API_BASE}/api/journal/${encodeURIComponent(id)}/photos`, {
    method: "POST",
    body: form,
    headers: { "X-Access-Code": code },
  }).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "사진 업로드에 실패했습니다."));
    return res.json() as Promise<JournalEntry>;
  });
};
export const deleteJournalPhoto = (code: string, id: string, photoId: string) =>
  journalFetch<JournalEntry>(`/${encodeURIComponent(id)}/photos/${encodeURIComponent(photoId)}`, code, {
    method: "DELETE",
  });

/** 관리자 화면 전용: 전체 학생 일지 조회(특정 학생만 보려면 owner에 이름을 넣는다), 모더레이션 삭제. */
export const adminListJournalEntries = (token: string, owner = "") => {
  const url = new URL(`${API_BASE}/api/journal`, urlBase());
  if (owner) url.searchParams.set("owner", owner);
  return apiFetch(url.toString(), { headers: { "X-Admin-Token": token } }).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "목록을 불러오지 못했습니다."));
    return res.json() as Promise<JournalEntry[]>;
  });
};
export const adminGetJournalEntry = (token: string, id: string) =>
  apiFetch(`${API_BASE}/api/journal/${encodeURIComponent(id)}`, { headers: { "X-Admin-Token": token } }).then(
    async (res) => {
      if (!res.ok) throw new Error(await extractErrorMessage(res, "일지를 찾을 수 없습니다."));
      return res.json() as Promise<JournalEntry>;
    }
  );
export const adminDeleteJournalEntry = (token: string, id: string) =>
  apiFetch(`${API_BASE}/api/journal/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "X-Admin-Token": token },
  }).then(async (res) => {
    if (!res.ok) throw new Error(await extractErrorMessage(res, "삭제에 실패했습니다."));
  });

/* ---- 현장 실습 매칭 & 스킬 뱃지 (자동화 기능과 같은 가입신청→관리자승인→코드 방식) ---- */
export type RecruitingRole = "EXPERT" | "STUDENT";
export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED";
export type JobStatusValue = "OPEN" | "CLOSED" | "COMPLETED";
export type ApplicationStatusValue = "PENDING" | "APPROVED" | "REJECTED" | "COMPLETED";
export type JobAudience = "STUDENT" | "EXPERT";
export type ScoutStatusValue = "PENDING" | "ACCEPTED" | "DECLINED";
export type CommunityCategoryValue = "TIP" | "MATERIAL_SHARE" | "QNA";

export interface RecruitingUser {
  id: number;
  name: string;
  role: RecruitingRole | "ADMIN";
  phone_number: string;
  daily_wage: number;
  approval_status: ApprovalStatus;
  xp: number;
  level: number;
  badge_count: number;
}
export interface RecruitingSignupResult {
  request_token: string;
  name: string;
  approval_status: ApprovalStatus;
}
export interface RecruitingSignupStatus {
  name: string;
  approval_status: ApprovalStatus;
  access_code: string | null;
}
export interface SkillBadge {
  id: number;
  badge_name: string;
  description: string;
  tier: number;
  is_official: boolean;
  requires_endorsements: number;
}
export interface MyBadge {
  badge_id: number;
  badge_name: string;
  description: string;
  acquired_date: string;
}
export interface FieldJob {
  id: number;
  expert_id: number;
  location: string;
  job_date: string;
  required_badge_id: number;
  required_badge_name: string;
  pay: number;
  status: JobStatusValue;
  audience: JobAudience;
  deposit_confirmed: boolean;
}
export interface JobApplication {
  id: number;
  job_id: number;
  student_id: number;
  status: ApplicationStatusValue;
  applied_at: string;
}
export interface MyApplication {
  id: number;
  status: ApplicationStatusValue;
  applied_at: string;
  job_id: number;
  job_location: string;
  job_date: string;
  job_pay: number;
  job_status: JobStatusValue;
}
export interface Applicant {
  id: number;
  status: ApplicationStatusValue;
  applied_at: string;
  student_id: number;
  student_name: string;
  student_phone: string;
  student_level: number;
  student_badge_count: number;
}

export interface JobReview {
  id: number;
  job_application_id: number;
  reviewer_id: number;
  rating: number;
  recommended_badge_id: number | null;
  comment: string;
  created_at: string;
}
export interface StudentDirectoryRow {
  id: number;
  name: string;
  level: number;
  xp: number;
  badge_count: number;
  badge_names: string[];
}
export interface ScoutRequest {
  id: number;
  scout_id: number;
  scout_name: string;
  target_user_id: number;
  target_name: string;
  field_job_id: number | null;
  message: string;
  status: ScoutStatusValue;
  created_at: string;
}
export interface CommunityPost {
  id: number;
  author_id: number;
  author_name: string;
  author_level: number;
  category: CommunityCategoryValue;
  title: string;
  body: string;
  created_at: string;
  comment_count: number;
}
export interface CommunityComment {
  id: number;
  post_id: number;
  author_id: number;
  author_name: string;
  author_level: number;
  body: string;
  created_at: string;
}
export interface CommunityPostDetail extends CommunityPost {
  comments: CommunityComment[];
}

async function recruitingFetch<T>(path: string, code: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/recruiting${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Access-Code": code, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}
async function recruitingPublicFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/recruiting${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}

export const recruitingSignup = (payload: {
  name: string;
  role: RecruitingRole;
  phone_number: string;
  daily_wage?: number;
}) => recruitingPublicFetch<RecruitingSignupResult>("/signup", { method: "POST", body: JSON.stringify(payload) });
export const recruitingSignupStatus = (requestToken: string) =>
  recruitingPublicFetch<RecruitingSignupStatus>(`/signup/${encodeURIComponent(requestToken)}`);

/** 이 기기(조공/기공)의 FCM 토큰을 등록한다 — 지명 호출·헬프콜 알림용. */
export const registerRecruitingPushToken = (code: string, token: string) =>
  recruitingFetch<{ ok: boolean }>("/push-token", code, { method: "POST", body: JSON.stringify({ token }) });

export const recruitingMe = (code: string) => recruitingFetch<RecruitingUser>("/me", code);
export const recruitingBadges = (code: string) => recruitingFetch<SkillBadge[]>("/badges", code);
export const recruitingMyBadges = (code: string) => recruitingFetch<MyBadge[]>("/me/badges", code);
export const recruitingMyApplications = (code: string) => recruitingFetch<MyApplication[]>("/me/applications", code);
export const recruitingOpenJobs = (code: string) => recruitingFetch<FieldJob[]>("/field-jobs", code);
export const recruitingMyJobs = (code: string) => recruitingFetch<FieldJob[]>("/me/field-jobs", code);
export const recruitingCreateJob = (
  code: string,
  payload: { location: string; job_date: string; required_badge_id: number; pay: number; audience?: JobAudience },
) => recruitingFetch<FieldJob>("/field-jobs", code, { method: "POST", body: JSON.stringify(payload) });
export const recruitingApply = (code: string, jobId: number) =>
  recruitingFetch<JobApplication>(`/field-jobs/${jobId}/apply`, code, { method: "POST" });
export const recruitingApplicants = (code: string, jobId: number) =>
  recruitingFetch<Applicant[]>(`/field-jobs/${jobId}/applications`, code);
export const recruitingDecide = (code: string, jobId: number, applicationId: number, status: "APPROVED" | "REJECTED") =>
  recruitingFetch<JobApplication>(`/field-jobs/${jobId}/applications/${applicationId}/decision`, code, {
    method: "POST",
    body: JSON.stringify({ status }),
  });

/* ---- 레벨 기반 생태계 — 현장 완료/리뷰, 지명 호출, 커뮤니티 ---- */
export const recruitingCompleteApplication = (code: string, jobId: number, applicationId: number) =>
  recruitingFetch<JobApplication>(`/field-jobs/${jobId}/applications/${applicationId}/complete`, code, {
    method: "POST",
  });
export const recruitingReviewApplication = (
  code: string,
  jobId: number,
  applicationId: number,
  payload: { rating: number; recommended_badge_id?: number | null; comment?: string },
) =>
  recruitingFetch<JobReview>(`/field-jobs/${jobId}/applications/${applicationId}/review`, code, {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const recruitingMyReviews = (code: string) => recruitingFetch<JobReview[]>("/me/reviews", code);

export const recruitingStudents = (code: string) => recruitingFetch<StudentDirectoryRow[]>("/students", code);
export const recruitingCreateScoutRequest = (
  code: string,
  payload: { target_user_id: number; field_job_id?: number | null; message?: string },
) => recruitingFetch<ScoutRequest>("/scout-requests", code, { method: "POST", body: JSON.stringify(payload) });
export const recruitingMyScoutRequests = (code: string) => recruitingFetch<ScoutRequest[]>("/me/scout-requests", code);
export const recruitingMySentScoutRequests = (code: string) =>
  recruitingFetch<ScoutRequest[]>("/me/scout-requests/sent", code);
export const recruitingDecideScoutRequest = (code: string, requestId: number, status: "ACCEPTED" | "DECLINED") =>
  recruitingFetch<ScoutRequest>(`/scout-requests/${requestId}/decision`, code, {
    method: "POST",
    body: JSON.stringify({ status }),
  });

export const recruitingCommunityPosts = (code: string) => recruitingFetch<CommunityPost[]>("/community/posts", code);
export const recruitingCreateCommunityPost = (
  code: string,
  payload: { category: CommunityCategoryValue; title: string; body: string },
) => recruitingFetch<CommunityPost>("/community/posts", code, { method: "POST", body: JSON.stringify(payload) });
export const recruitingCommunityPostDetail = (code: string, postId: number) =>
  recruitingFetch<CommunityPostDetail>(`/community/posts/${postId}`, code);
export const recruitingCreateCommunityComment = (code: string, postId: number, body: string) =>
  recruitingFetch<CommunityComment>(`/community/posts/${postId}/comments`, code, {
    method: "POST",
    body: JSON.stringify({ body }),
  });

/* ---- AI 마감 검수(QA 스캔) ---- */
export interface QaResult {
  verdict?: string;
  defects?: { type: string; description: string }[];
  notes?: string;
}
export interface ApplicationPhoto {
  id: number;
  job_application_id: number;
  photo_url: string;
  qa_result: QaResult;
  uploaded_at: string;
}
export async function recruitingUploadApplicationPhoto(
  code: string,
  jobId: number,
  applicationId: number,
  file: File,
): Promise<ApplicationPhoto> {
  const form = new FormData();
  form.append("photo", file);
  const res = await apiFetch(`${API_BASE}/api/recruiting/field-jobs/${jobId}/applications/${applicationId}/photos`, {
    method: "POST",
    body: form,
    headers: { "X-Access-Code": code },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "사진을 올리지 못했습니다."));
  return res.json();
}
export const recruitingApplicationPhotos = (code: string, jobId: number, applicationId: number) =>
  recruitingFetch<ApplicationPhoto[]>(`/field-jobs/${jobId}/applications/${applicationId}/photos`, code);

/* ---- 스마트 캘린더 ---- */
export interface CalendarApplicantSummary {
  pending: number;
  approved: number;
  completed: number;
  rejected: number;
}
export interface CalendarJobRow {
  id: number;
  location: string;
  job_date: string;
  pay: number;
  status: JobStatusValue;
  audience: JobAudience;
  deposit_confirmed: boolean;
  applicants: CalendarApplicantSummary;
}
export const recruitingCalendar = (code: string, month: string) =>
  recruitingFetch<CalendarJobRow[]>(`/calendar?month=${encodeURIComponent(month)}`, code);
export const recruitingSetDepositConfirmed = (code: string, jobId: number, confirmed: boolean) =>
  recruitingFetch<FieldJob>(`/field-jobs/${jobId}/deposit`, code, {
    method: "POST",
    body: JSON.stringify({ confirmed }),
  });

/* ---- 디지털 보증서(공개, 고객 공유용) ---- */
export interface Warranty {
  job_id: string;
  item_names: string[];
  completed_at: string;
  warranty_expires_at: string;
  after_image_url: string | null;
  maintenance_tips: string[];
}
export async function getWarranty(jobId: string): Promise<Warranty> {
  const res = await apiFetch(`${API_BASE}/api/warranty/${jobId}`);
  if (!res.ok) throw new Error(await extractErrorMessage(res, "보증서를 찾을 수 없습니다."));
  return res.json();
}

/* ---- 날씨 연동 들뜸·기포 하자 방지 주의보 ---- */
export type WeatherAdvisoryLevel = "warning" | "caution" | "ok";
export interface WeatherAdvisory {
  available: boolean;
  location: string;
  temp_c: number | null;
  humidity: number | null;
  description: string;
  level: WeatherAdvisoryLevel;
  message: string;
}
export async function getWeatherAdvisory(location?: string): Promise<WeatherAdvisory> {
  const url = new URL(`${API_BASE}/api/weather/advisory`, urlBase());
  if (location) url.searchParams.set("location", location);
  const res = await apiFetch(url.toString());
  if (!res.ok) throw new Error(await extractErrorMessage(res, "날씨 정보를 불러오지 못했습니다."));
  return res.json();
}

/* 관리자 화면 전용(/admin/recruiting): 가입 승인/거절, 뱃지·계정 직접 생성. */
async function adminRecruitingFetch<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_BASE}/api/recruiting${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Admin-Token": token, ...init.headers },
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res, "요청에 실패했습니다."));
  return res.json();
}
export const adminRecruitingRequests = (token: string) => adminRecruitingFetch<RecruitingUser[]>("/admin/requests", token);
export const adminRecruitingApprove = (token: string, userId: number, accessCode: string) =>
  adminRecruitingFetch<RecruitingUser>(`/admin/requests/${userId}/approve`, token, {
    method: "POST",
    body: JSON.stringify({ access_code: accessCode }),
  });
export const adminRecruitingReject = (token: string, userId: number) =>
  adminRecruitingFetch<RecruitingUser>(`/admin/requests/${userId}/reject`, token, { method: "POST" });
export const adminRecruitingBadges = (token: string) => adminRecruitingFetch<SkillBadge[]>("/admin/badges", token);
export const adminRecruitingCreateBadge = (
  token: string,
  payload: { badge_name: string; description: string; tier?: number; is_official?: boolean; requires_endorsements?: number },
) =>
  adminRecruitingFetch<SkillBadge>("/admin/badges", token, {
    method: "POST",
    body: JSON.stringify(payload),
  });
export const adminRecruitingAwardBadge = (token: string, userId: number, badgeId: number) =>
  adminRecruitingFetch<{ user_id: number; badge_id: number }>(`/admin/users/${userId}/badges/${badgeId}`, token, {
    method: "POST",
  });

/* ---- 매칭 관제소(Admin Oversight) ---- */
export interface AdminApplicationRow {
  id: number;
  applicant_name: string;
  applicant_role: RecruitingRole | "ADMIN";
  status: ApplicationStatusValue;
  applied_at: string;
}
export interface AdminFieldJobRow {
  id: number;
  expert_name: string;
  location: string;
  job_date: string;
  pay: number;
  status: JobStatusValue;
  audience: JobAudience;
  deposit_confirmed: boolean;
  applications: AdminApplicationRow[];
}
export const adminRecruitingOverview = (token: string) =>
  adminRecruitingFetch<{ jobs: AdminFieldJobRow[] }>("/admin/overview", token);
export const adminRecruitingCancelApplication = (token: string, applicationId: number) =>
  adminRecruitingFetch<JobApplication>(`/admin/applications/${applicationId}/cancel`, token, { method: "POST" });
