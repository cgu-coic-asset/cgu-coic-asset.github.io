/**
 * 前台中英文切換（M2-19）：訪客與保管人會用到的頁面（可借設備、申請、查詢、掃描、公開資產頁）。
 * 管理頁維持中文（2026-11-28 決定：之後再說）。列印的借用單一律中英並陳。
 * 用法：t('中文') 回傳目前語言的文字；t('可借 {0}／共 {1}', 3, 5) 以 {n} 帶入數字。找不到英文就用中文。
 * 學校的正式名稱：College of Intelligent Computing（COIC）。
 */

const LANG_KEY = 'asset.lang';

const EN = {
  // 頂列、分頁列
  '資產管理': 'Asset Management', '設備借用': 'Equipment Loans', '智慧運算學院': 'College of Intelligent Computing',
  '首頁': 'Home', '掃描': 'Scan', '可借設備': 'Equipment', '返回': 'Back', '登出': 'Sign out', '登入': 'Sign in',
  // 可借設備
  '{0}可借設備': '{0} Equipment for Loan',
  '選好數量後按下方「申請借用」，印出申請單找老師與主管簽名，再帶到系辦。': 'Choose quantities, tap “Apply” below, print the form, get it signed by your advisor and the unit head, then bring it to the department office.',
  '查詢已申請的': 'Look up an application',
  '搜尋名稱、規格、編號': 'Search name, model or number', '搜尋設備': 'Search equipment', '掃描 QR': 'Scan QR',
  '全部': 'All', '現在可借': 'Available now', '顯示': 'Show',
  '可借 {0}／共 {1}': '{0} of {1} available', '目前不能借（共 {0}）': 'Unavailable ({0} total)',
  '少借一件 {0}': 'One fewer {0}', '多借一件 {0}': 'One more {0}',
  '沒有符合的設備。': 'No matching equipment.', '目前沒有開放借用的設備。': 'No equipment is open for loan right now.',
  '已選 {0} 件': '{0} selected', '申請借用': 'Apply', '請先選要借的件數': 'Choose at least one item first',
  '載入中…': 'Loading…',
  '等比較久，系統可能剛更新或忙碌中。': 'This is taking a while. The system may have just been updated or is busy.', '重試': 'Retry',
  '系統等太久沒有回應，請稍後按「重試」': 'The system took too long to respond. Please tap “Retry” later.',
  '管理者與保管人請按右上角登入。': 'Staff and custodians: sign in at the top right.',
  '您的帳號尚未開通，請聯絡系辦。': 'Your account is not activated yet. Please contact the department office.',
  固定資產: 'Fixed asset', 保管品: 'Custody item', 無帳耗材附件: 'Accessory / consumable', 系所物品: 'Department item',
  // 借用狀態（後端值）
  可借用: 'Available', 借出中: 'On loan', 暫停借用: 'Suspended', 不開放借用: 'Not for loan', 已有人申請: 'Requested',
  申請中: 'Applied', 已歸還: 'Returned', 已作廢: 'Cancelled',
  // 申請表
  '申請借用（{0} 件）': 'Apply ({0} items)', '借用物品（{0} 件）': 'Items ({0})', '修改選擇': 'Change selection', '還沒有選物品。': 'No items selected yet.',
  '到可借設備選物品': 'Choose equipment',
  身分: 'Status', 學生: 'Student', 教職員: 'Faculty / Staff', 借用人姓名: 'Name', 學號或職號: 'Student / Staff ID', 系所單位: 'Department',
  手機: 'Mobile', 分機: 'Extension', 指導教授: 'Advisor', 用途: 'Purpose', 使用地點: 'Location of use', 預計借出日: 'Loan date',
  預計歸還日: 'Return date', 備註: 'Notes', '（選填）': ' (optional)', '指導教授（學生必填）': 'Advisor (required for students)',
  '送出後會產生借用單號，請印出（或存 PDF），找指導教授與保管單位主管簽名後帶到系辦。物品屬於不同保管單位時會分成幾張，每張各找一位主管簽。資料只用於本次借用管理。':
    'After submitting you get a loan number. Print the form (or save as PDF), have it signed by your advisor and the head of the custodial unit, then bring it to the department office. Items from different units are split into separate forms, each signed by that unit’s head. Your data is used only to manage this loan.',
  送出申請: 'Submit', 網站: 'Website',
  // 續借
  '上傳中…': 'Uploading…',
  續借: 'Extension', 借用單號: 'Loan No.', 應還日期: 'Due date', 有人候補: 'Someone waiting', 這張借用證明已失效: 'This certificate is no longer valid',
  '已續借，目前有效的是 {0}，請以新的借用證明為準。': 'The loan has been extended. The valid certificate is {0}.',
  '已續借 {0} 次（上限 {1} 次）': 'Extended {0} time(s) (limit {1})', 續借申請等系辦確認: 'Extension request awaiting office confirmation', 續借至: 'Extend to', 申請編號: 'Request No.',
  '請列印續借申請單（L06），找指導教授簽名後交到系辦；系辦確認後會印新的借用證明。': 'Print the extension request (L06), have your advisor sign it and bring it to the office. A new loan certificate will be issued after confirmation.',
  '列印續借申請單 L06': 'Print extension request L06', 目前不能線上續借: 'Online extension is not available', '每次最長 {0} 個月，最晚 {1}。': 'Up to {0} months each time; latest {1}.',
  '已超過續借上限，這次需要保管單位主管簽名。': 'The extension limit is exceeded; the head of unit must also sign this time.', 續借原因: 'Reason for extension',
  '現況照片（{0}～{1} 張，拍設備全貌與配件）': 'Current photos ({0}–{1}, the whole item and accessories)', 拍照或選照片: 'Take or choose a photo', 送出續借申請: 'Submit extension request',
  '已上傳 {0} 張': '{0} uploaded', '現況照片最多 {0} 張': 'At most {0} photos', '已送出續借申請。': 'Extension request submitted.', 申請續借: 'Request extension',
  只有借出中的單可以續借: 'Only loans currently out can be extended', '已經逾期，不能線上續借，請洽系辦': 'The loan is overdue and cannot be extended online. Please contact the office.',
  已經有一筆續借申請等系辦確認: 'An extension request is already awaiting confirmation', '有人在候補同款設備，不能續借，請到期歸還': 'Someone is waiting for the same item, so it cannot be extended. Please return it by the due date.',
  請填續借到哪一天: 'Please choose the new due date', 續借日期要晚於原應還日: 'The new date must be after the current due date', 請填續借原因: 'Please enter a reason',
  // 候補
  '登記候補': 'Join waitlist', '{0} 人候補中': '{0} waiting', '需要幾件': 'How many',
  '這款目前都借出或已有人申請。登記後，有可借的會依登記先後寄信通知您，再到網站申請（先申請先借）。':
    'All units are on loan or requested. Join the waitlist and we will email you in order when one becomes available; then apply on the website (first come, first served).',
  '已登記候補': 'You are on the waitlist', '候補編號 {0}': 'Waitlist No. {0}', '前面還有 {0} 人在等這款。': '{0} people are ahead of you.',
  '您是第一位候補。': 'You are first in line.', '有可借的會寄信到您的 Email，請留意信件（也看看垃圾信件匣）。': 'We will email you when it is available (please also check your spam folder).',
  '請選擇要候補的設備': 'Please choose the equipment', '請填借用人姓名': 'Please enter your name', '請填手機': 'Please enter your mobile number', '請填 Email': 'Please enter your email',
  '這支手機已經在候補這款設備了': 'This mobile number is already on the waitlist for this item', '這款現在有可借的，請直接申請': 'This item is available now. Please apply directly.',
  '找不到這款設備，請重新整理清單': 'Item not found. Please reload the list.', '目前申請太多，請稍後再試': 'Too many requests. Please try again later.',
  // 送出後、查詢
  '借用人請用單號與手機查詢。': 'Borrowers: look up your loan with the loan number and mobile number.',
  '已送出申請。': 'Application submitted.',
  '借用單號 {0}': 'Loan number {0}',
  '（物品屬於不同保管單位，分成 {0} 張，每張各找一位主管簽名）': ' (items belong to different custodial units, so there are {0} forms, each signed by that unit’s head)',
  '。請按「列印借用單」印出或存成 PDF，簽好後帶到系辦借出。之後可用單號與手機在「查詢借用單」再印一次。': '. Tap “Print” to print or save as PDF, get it signed and bring it to the office. You can reprint it later with the loan number and your mobile number.',
  列印借用單: 'Print', 回可借設備: 'Back to equipment', 查詢借用單: 'Look up a loan',
  // 查詢借用單：用學號找、依進度重印
  用單號查: 'By loan number', '單子掉了、忘了單號': 'Lost the form / forgot the number',
  '用申請時填的學號（職號）與手機，列出您還沒結束的借用單，可重印需要簽名的單子。': 'Enter the ID and mobile number you used when applying to list your open loans and reprint any form that still needs signatures.',
  您的借用單: 'Your loans', 歸還收據: 'Return receipts', 全部歸還: 'All returned', 列印歸還收據: 'Print receipt', 列印: 'Print', '查看／列印歸還收據': 'View / print return receipt',
  '用申請時填的學號（職號）與手機列出您的借用單：可重印需要簽名的單子，已歸還的可印歸還收據。': 'Enter the ID and mobile number you used when applying to list your loans, reprint forms that still need signatures, or print return receipts.',
  '找不到您的借用單，請確認學號與手機（作廢的單不會列出）': 'No loans found. Please check your ID and mobile number (cancelled loans are not listed).', 借用期間: 'Loan period', 回查詢: 'Back to lookup', 借用單: 'Loan', 查看: 'View',
  '重印借用申請單（L01）': 'Reprint application form (L01)', '重印續借申請單（L06）': 'Reprint extension form (L06)', '查看／申請續借': 'View / request extension',
  '已借出，但還缺主管簽名：請重印這張找主管簽名後交到系辦。': 'Checked out, but the unit head has not signed yet: reprint this form, get it signed and hand it in at the office.',
  '申請中：請重印這張找老師與主管簽名，再帶到系辦借出。': 'Applied: reprint this form, get it signed by your advisor and the unit head, then bring it to the office.',
  '借用證明由系辦借出時印給您；遺失請洽系辦。要延長借用請按「申請續借」。': 'The loan certificate is printed by the office at checkout; if lost, please contact the office. To extend, tap “Request extension”.',
  '這張單已經結束。': 'This loan is closed.',
  '請填學號（職號）與申請時的手機': 'Please enter your ID and the mobile number you used when applying',
  '查詢太多次，請一小時後再試或洽系辦': 'Too many attempts. Please try again in an hour or contact the office.',
  '找不到進行中的借用單，請確認學號與手機（已歸還或作廢的單不會列出）': 'No open loans found. Please check your ID and mobile number (returned or cancelled loans are not listed).',
  '借用單號（例 L20261116-01）': 'Loan number (e.g. L20261116-01)', '申請時填的手機': 'Mobile number used when applying', 查詢: 'Look up',
  // 公開資產頁、掃描
  類型: 'Type', 編號: 'Number', 規格: 'Model', 單位: 'Unit', '（未編號）': '(no number)', 代表照片: 'Photo',
  '找不到這個編號，請確認 QR 貼紙是否正確。': 'Number not found. Please check the QR label.',
  '這件設備開放借用，請到「可借設備」申請。': 'This item can be borrowed. Apply from the Equipment page.',
  再掃一件: 'Scan another', 回首頁: 'Home',
  '管理者請按右上角登入，登入後會直接進入這件的管理頁。': 'Staff: sign in at the top right to open the management page for this item.',
  '掃描 QR 貼紙': 'Scan a QR label', '正在開啟相機…': 'Opening camera…', 或輸入編號: 'Or enter a number',
  '資產編號、保管品 QR碼、系所編號（CB-001）': 'Asset number, custody QR code or item number (CB-001)',
  '這個瀏覽器不支援相機，請用手機相機 App 掃描，或在下方輸入編號。': 'This browser cannot use the camera. Scan with your phone’s camera app or enter the number below.',
  '無法開啟相機（{0}）。請用手機相機 App 掃描，或在下方輸入編號。': 'Cannot open the camera ({0}). Scan with your phone’s camera app or enter the number below.',
  沒有允許使用相機: 'camera permission denied',
  '無法載入掃描元件，請在下方輸入編號。': 'Cannot load the scanner. Please enter the number below.',
  '把要掃的那一張 QR 放在白框中間（同一張紙上有多張貼紙時，只認框內的）。': 'Put the QR code inside the white frame (only the one inside the frame is read).',
  '這不是本系統的 QR 貼紙：{0}': 'Not a QR label from this system: {0}', '這不是本系統的 QR 貼紙': 'Not a QR label from this system', 看不懂這個編號: 'Unrecognized number',
  // 訊息（前後端檢查）
  '身分請選學生或教職員': 'Choose Student or Faculty / Staff', '學生請填寫指導教授': 'Students must enter an advisor', '分機只能是數字': 'Extension must be digits',
  '手機格式不正確（例：0912345678）': 'Invalid mobile number (e.g. 0912345678)', 'Email 格式不正確': 'Invalid email',
  '學號或職號只能是英數字': 'ID must be letters and digits only', '預計借出日格式不正確': 'Invalid loan date', '預計歸還日格式不正確': 'Invalid return date',
  '預計借出日不能早於今天': 'Loan date cannot be earlier than today', '預計歸還日不能早於借出日': 'Return date cannot be earlier than loan date',
  '請至少選一件物品': 'Choose at least one item', '無法送出，請重新整理後再試': 'Could not submit. Please reload and try again.',
  '請確認資料後再按一次送出': 'Please check your details and tap Submit again.',
  '目前申請太多，請稍後再試或洽系辦': 'Too many applications right now. Please try later or contact the office.',
  '找不到這張借用單，請確認單號與手機': 'Loan not found. Please check the loan number and mobile number.',
  '無法連線，請確認網路後再試': 'Cannot connect. Please check your network and try again.',
};

/** 有變數的訊息（後端或 shared 檢查產生）：中文樣式 → 英文。 */
const EN_PATTERNS = [
  [/^每次續借最長 (\d+) 個月（最晚 (.+)）$/, (m) => 'Each extension is at most ' + m[1] + ' months (latest ' + m[2] + ')'],
  [/^請上傳 (\d+)～(\d+) 張現況照片$/, (m) => 'Please upload ' + m[1] + '–' + m[2] + ' current photos'],
  [/^現況照片最多 (\d+) 張$/, (m) => 'At most ' + m[1] + ' photos'],
  [/^同一支手機最多同時候補 (\d+) 款$/, (m) => 'One mobile number can wait for at most ' + m[1] + ' items at a time'],
  [/^請填寫(.+)$/, (m) => 'Please enter ' + (EN[m[1]] || m[1])],
  [/^借用最多 (\d+) 天$/, (m) => 'Loans are limited to ' + m[1] + ' days'],
  [/^一張借用單最多 (\d+) 件$/, (m) => 'At most ' + m[1] + ' items per loan'],
  [/^(.+) 目前不能借，請重新整理清單$/, (m) => m[1] + ' is no longer available. Please reload the list.'],
  [/^(.+) 已有人申請，請改選其他件$/, (m) => m[1] + ' has already been requested. Please choose another.'],
  [/^找不到物品 (.+)，請重新整理清單$/, (m) => 'Item ' + m[1] + ' not found. Please reload the list.'],
  [/^同一手機或 Email 一小時內最多送出 (\d+) 張，請稍後再試$/, (m) => 'At most ' + m[1] + ' applications per hour from the same mobile or email. Please try later.'],
  [/^您已有 (\d+) 張申請中的借用單，請先到系辦借出或等候作廢$/, (m) => 'You already have ' + m[1] + ' pending applications. Please collect them at the office or wait for them to expire.'],
];

function detectLang() {
  let v = null;
  try { v = localStorage.getItem(LANG_KEY); } catch (e) { /* 私密瀏覽 */ }
  if (v === 'zh' || v === 'en') return v;
  return /^zh\b/i.test(navigator.language || 'zh') ? 'zh' : 'en';
}

let currentLang = detectLang();

/** 目前是否顯示英文（管理者一律中文）。 */
function isEn() {
  return currentLang === 'en' && !(typeof state !== 'undefined' && state.me && can(state.me.role, 'asset.view'));
}

function setLang(lang) {
  currentLang = lang === 'en' ? 'en' : 'zh';
  try { localStorage.setItem(LANG_KEY, currentLang); } catch (e) { /* 私密瀏覽 */ }
}

function t(zh) {
  const args = Array.prototype.slice.call(arguments, 1);
  let s = isEn() && EN[zh] !== undefined ? EN[zh] : zh;
  args.forEach((a, i) => { s = s.split('{' + i + '}').join(a); });
  return s;
}

/** 前後端訊息翻成英文（多則以「；」或換行分隔）；認不得的維持中文。 */
function tMsg(msg) {
  if (!isEn()) return msg;
  return String(msg || '').split(/；|\n/).map((part) => {
    const p = part.trim();
    if (EN[p] !== undefined) return EN[p];
    for (const [re, fn] of EN_PATTERNS) { const m = p.match(re); if (m) return fn(m); }
    return p;
  }).join('; ');
}

/** 中英並陳（列印的表單用）：「借用人姓名 Name」。 */
function bi(zh) {
  return EN[zh] ? zh + ' <span class="en">' + EN[zh] + '</span>' : zh;
}
