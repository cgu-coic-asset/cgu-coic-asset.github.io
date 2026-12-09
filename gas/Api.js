/**
 * 動作路由：每個動作登記需要的權限、是否為寫入、處理函式。
 * 寫入動作一律取得指令碼鎖，避免同時寫入互相覆蓋。
 */

function actions_() {
  return {
    'version': { handler: function () { return { version: APP_VERSION }; } },
    'whoami': {
      handler: function (payload, actor) {
        const me = { email: actor.email, name: actor.name, role: actor.role, loggedIn: actor.loggedIn, codes: actor.codes };
        if (can(actor.role, 'loan.manage')) me.temp = tempEnabled(setting_(TEMP_SETTING));
        if (can(actor.role, 'inventory.self')) me.invPhoto = invPhotoOn_();
        return me;
      },
    },
    // 合併讀取（前端預先載入用）：一次跑多個可快取的讀取動作，各自檢查權限
    'batch': { handler: batch_ },
    // 帳號：Super 管全部，Admin 只能管 User（細部檢查在 Admin.js）
    'admin.list': { perm: 'user.manage', handler: adminList_ },
    'admin.add': { perm: 'user.manage', write: true, handler: adminAdd_ },
    'admin.update': { perm: 'user.manage', write: true, handler: adminUpdate_ },
    'my.assets': { perm: 'self.view', handler: myAssets_ },
    // 公開資訊（訪客掃 QR）：只回傳 shared/publicView.js 定義的欄位
    'public.get': { perm: 'public.view', handler: publicGet_ },
    'public.photo': { perm: 'public.view', handler: publicPhoto_ },
    'public.list': { perm: 'public.view', handler: publicList_ },
    // 盤點：批次由 Admin 管；盤點一件與照片 User 也能（限自己名下，記為自行盤點）
    'inventory.batches': { perm: 'inventory.record', handler: inventoryBatches_ },
    'inventory.batch': { perm: 'inventory.record', handler: inventoryBatch_ },
    'inventory.createBatch': { perm: 'inventory.record', write: true, handler: inventoryCreateBatch_ },
    'inventory.closeBatch': { perm: 'inventory.record', write: true, handler: inventoryCloseBatch_ },
    'inventory.reject': { perm: 'inventory.record', write: true, handler: inventoryReject_ },
    'inventory.active': { perm: 'inventory.self', handler: inventoryActive_ },
    'inventory.photo': { perm: 'inventory.self', write: true, handler: inventoryPhoto_ },
    'inventory.record': { perm: 'inventory.self', write: true, handler: inventoryRecord_ },
    // prepare：上鎖前先做（建雲端檔），不必讓其他人排隊等
    'inventory.submit': { perm: 'inventory.self', write: true, prepare: prepareInventorySubmit_, handler: inventorySubmit_ },
    'inventory.submitMany': { perm: 'inventory.self', write: true, prepare: prepareInventorySubmitMany_, handler: inventorySubmitMany_ },
    'inventory.markMany': { perm: 'inventory.record', write: true, handler: inventoryMarkMany_ },
    'inventory.setPhoto': { perm: 'system.manage', write: true, handler: inventorySetPhoto_ },
    'inventory.approve': { perm: 'inventory.approve', write: true, handler: inventoryApprove_ },
    'inventory.voidBatch': { perm: 'inventory.approve', write: true, handler: inventoryVoidBatch_ },
    'inventory.restoreBatch': { perm: 'inventory.approve', write: true, handler: inventoryRestoreBatch_ },
    'inventory.purgeBatch': { perm: 'inventory.approve', write: true, handler: inventoryPurgeBatch_ },
    // 異常案件：Admin 登記（自動停借）；只有 Super 能結案
    'case.list': { perm: 'case.open', handler: caseList_ },
    'case.open': { perm: 'case.open', write: true, handler: caseOpen_ },
    'case.close': { perm: 'case.close', write: true, handler: caseClose_ },
    'case.delete': { perm: 'case.purge', write: true, handler: caseDelete_ },
    // 處理方式、裁定欄位、附件（Admin），L04 列印用
    'case.get': { perm: 'case.open', handler: caseGet_ },
    'clearance.data': { perm: 'clearance.view', handler: clearanceData_ },
    'case.update': { perm: 'case.open', write: true, handler: caseUpdate_ },
    'case.attach': { perm: 'case.open', write: true, handler: caseAttach_ },
    'case.file': { perm: 'case.open', handler: caseFile_ },
    // 借用 A：公開申請、以單號＋手機查詢
    'loan.apply': { perm: 'loan.apply', write: true, handler: loanApply_ },
    'loan.lookup': { perm: 'loan.apply', handler: loanLookup_ },
    'loan.find': { perm: 'loan.apply', write: false, handler: loanFind_ },
    'loan.list': { perm: 'loan.manage', handler: loanList_ },
    'loan.reminders': { perm: 'loan.manage', handler: loanReminders_ },
    'loan.get': { perm: 'loan.manage', handler: loanGet_ },
    'loan.photo': { perm: 'loan.manage', write: true, handler: loanPhoto_ },
    'loan.checkout': { perm: 'loan.manage', write: true, handler: loanCheckout_ },
    'loan.return': { perm: 'loan.manage', write: true, handler: loanReturn_ },
    // 作廢（申請中 → 回收區）、從回收區重新申請、Super 立即永久刪除
    'loan.void': { perm: 'loan.manage', write: true, handler: loanVoid_ },
    'loan.approve': { perm: 'loan.manage', write: true, handler: loanApprove_ },
    // 續借：借用人以單號＋手機申請；管理者上傳 L06、核准或退回
    'renew.info': { perm: 'loan.apply', handler: renewInfo_ },
    'renew.photo': { perm: 'loan.apply', write: true, handler: renewPhoto_ },
    'renew.request': { perm: 'loan.apply', write: true, handler: renewRequest_ },
    'renew.file': { perm: 'loan.manage', handler: renewFile_ },
    'renew.uploadL06': { perm: 'loan.manage', write: true, handler: renewUploadL06_ },
    'renew.approve': { perm: 'loan.manage', write: true, handler: renewApprove_ },
    'renew.reject': { perm: 'loan.manage', write: true, handler: renewReject_ },
    // 候補：訪客登記；管理者查看、取消、手動檢查（平常歸還、作廢、每日排程會自動檢查並寄信）
    'wait.add': { perm: 'loan.apply', write: true, handler: waitAdd_ },
    'wait.list': { perm: 'loan.manage', handler: waitList_ },
    'wait.cancel': { perm: 'loan.manage', write: true, handler: waitCancel_ },
    'wait.check': { perm: 'loan.manage', write: true, handler: waitCheck_ },
    // 到期提醒信：Super 預覽與手動寄出（平常由每日排程寄）
    'loan.reminderPreview': { perm: 'system.manage', handler: loanReminderPreview_ },
    'loan.reminderSend': { perm: 'system.manage', write: true, handler: loanReminderSend_ },
    'loan.reapply': { perm: 'loan.manage', write: true, handler: loanReapply_ },
    'loan.purge': { perm: 'loan.purge', write: true, handler: loanPurge_ },
    // 臨時借用（建檔期間）：管理者代填，不改資產狀態；開關只有 Super
    'temp.list': { perm: 'loan.manage', handler: tempList_ },
    'temp.get': { perm: 'loan.manage', handler: tempGet_ },
    'temp.save': { perm: 'loan.manage', write: true, handler: tempSave_ },
    'temp.void': { perm: 'loan.manage', write: true, handler: tempVoid_ },
    'temp.attach': { perm: 'loan.manage', write: true, handler: tempAttach_ },
    'temp.file': { perm: 'loan.manage', handler: tempFile_ },
    'temp.setEnabled': { perm: 'system.manage', write: true, handler: tempSetEnabled_ },
    'managed.overview': { perm: 'asset.view', handler: managedOverview_ },
    'selfcheck.data': { perm: 'asset.view', handler: selfCheckData_ },
    'log.query': { perm: 'log.view', handler: logQuery_ },
    'system.status': { perm: 'system.manage', handler: systemStatus_ },
    'system.alerts': { perm: 'system.manage', handler: systemAlerts_ },
    'system.backup': { perm: 'system.manage', write: true, handler: systemBackup_ },
    'system.resetPreview': { perm: 'system.manage', handler: resetPreview_ },
    'system.reset': { perm: 'system.manage', write: true, handler: systemReset_ },
    'system.nasConfirm': { perm: 'system.manage', write: true, handler: systemNasConfirm_ },
    'system.cleanup': { perm: 'system.manage', write: true, handler: systemCleanup_ },
    'system.mask': { perm: 'system.manage', write: true, handler: systemMask_ },
    'system.archiveLogs': { perm: 'system.manage', write: true, handler: systemArchiveLogs_ },
    'handover.status': { perm: 'system.manage', handler: handoverStatus_ },
    'handover.preview': { perm: 'system.manage', handler: handoverPreview_ },
    'handover.restore': { perm: 'system.manage', write: true, handler: handoverRestore_ },
    'handover.relink': { perm: 'system.manage', write: true, handler: handoverRelink_ },
    'handover.download': { perm: 'system.manage', handler: handoverDownload_ },
    // 借用 B：固定資產借用與送修紀錄（User 限自己名下）
    'fixed.records': { perm: 'fixed.record', handler: fixedRecords_ },
    'fixed.add': { perm: 'fixed.record', write: true, handler: fixedRecordAdd_ },
    'fixed.update': { perm: 'fixed.record', write: true, handler: fixedRecordUpdate_ },
    'fixed.return': { perm: 'fixed.record', write: true, handler: fixedRecordReturn_ },
    'fixed.attach': { perm: 'fixed.record', write: true, handler: fixedAttach_ },
    'fixed.file': { perm: 'fixed.record', handler: fixedFile_ },
    // 借用記錄表 L02：預覽、建立輸出紀錄、重印、上傳簽好的掃描檔
    'l02.data': { perm: 'asset.view', handler: l02Data_ },
    'l02.create': { perm: 'asset.view', write: true, handler: l02Create_ },
    'l02.output': { perm: 'asset.view', handler: l02Output_ },
    'l02.attach': { perm: 'asset.view', write: true, handler: l02Attach_ },
    'l02.file': { perm: 'asset.view', handler: l02File_ },
    'loan.uploadScan': { perm: 'loan.manage', write: true, handler: loanUploadScan_ },
    'loan.scan': { perm: 'loan.manage', handler: loanScanGet_ },
    'item.create': { perm: 'asset.edit', write: true, handler: itemCreate_ },
    'item.fromCustody': { perm: 'asset.edit', write: true, handler: itemFromCustody_ },
    'item.fromFixed': { perm: 'asset.edit', write: true, handler: itemFromFixed_ },
    'item.number': { perm: 'asset.edit', write: true, handler: itemNumber_ },
    'item.delete': { perm: 'asset.edit', write: true, handler: itemDelete_ },
    'unit.list': { perm: 'asset.view', handler: unitList_ },
    'unit.save': { perm: 'unit.manage', write: true, handler: unitSave_ },
    'room.list': { perm: 'asset.view', handler: roomList_ },
    'room.save': { perm: 'asset.edit', write: true, handler: roomSave_ },
    'room.import': { perm: 'asset.edit', write: true, handler: roomImport_ },
    'room.counts': { perm: 'inventory.record', handler: roomCounts_ },
    'room.scan': { perm: 'inventory.record', write: true, handler: roomScan_ },
    'room.undo': { perm: 'inventory.record', write: true, handler: roomUndo_ },
    'room.apply': { perm: 'inventory.record', write: true, handler: roomApply_ },
    'room.spot': { perm: 'inventory.record', handler: roomSpot_ },
    'photo.upload': { perm: 'photo.upload', write: true, handler: photoUpload_ },
    'photo.list': { perm: 'asset.view', handler: photoList_ },
    'photo.get': { perm: 'asset.view', handler: photoGet_ },
    'photo.void': { perm: 'photo.upload', write: true, handler: photoVoid_ },
    'asset.list': { perm: 'asset.view', handler: assetList_ },
    'asset.get': { perm: 'asset.view', handler: assetGet_ },
    'asset.update': { perm: 'asset.edit', write: true, handler: assetUpdate_ },
    'asset.replaceName': { perm: 'asset.edit', write: true, handler: assetReplaceName_ },
    'asset.ensureQr': { perm: 'asset.edit', write: true, handler: assetEnsureQr_ },
    'asset.assign': { perm: 'asset.edit', write: true, handler: assetAssign_ },
    'import.current': { perm: 'asset.import', handler: importCurrent_ },
    'import.commit': { perm: 'asset.import', write: true, handler: importCommit_ },
  };
}

function handleRequest_(req) {
  const def = actions_()[req.action];
  if (!def) throw new AppError('UNKNOWN_ACTION', '未知的動作：' + req.action);

  const actor = getActor_(req);
  if (def.perm && !can(actor.role, def.perm)) {
    throw new AppError(actor.loggedIn ? 'FORBIDDEN' : 'UNAUTHENTICATED');
  }

  if (!def.write) {
    MEMO_ROWS_ = true;
    if (RESPONSE_CACHE_ACTIONS.indexOf(req.action) === -1) return { ok: true, data: def.handler(req.payload || {}, actor) };
    return { ok: true, data: cachedResponse_(req, actor, function () { return def.handler(req.payload || {}, actor); }) };
  }

  const prepared = def.prepare ? def.prepare(req.payload || {}, actor) : undefined;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    if (req.action === 'inventory.submit') trashPrepared_(prepared);
    if (req.action === 'inventory.submitMany') (prepared || []).forEach(trashPrepared_);
    throw new AppError('LOCK_TIMEOUT');
  }
  try {
    return { ok: true, data: def.handler(req.payload || {}, actor, prepared) };
  } finally {
    // 寫入後（失敗也算，可能寫了一半）讓所有快取的讀取結果失效
    bumpDataVersion_();
    lock.releaseLock();
  }
}

var BATCH_MAX = 8;

/** payload：{ calls: [{ action, payload }] }；回傳 { results: [{ ok, data } | { ok: false, error }] }，順序同 calls。 */
function batch_(payload, actor) {
  const calls = (payload.calls || []).slice(0, BATCH_MAX);
  const defs = actions_();
  return {
    results: calls.map(function (c) {
      try {
        const def = defs[c.action];
        if (!def || def.write || RESPONSE_CACHE_ACTIONS.indexOf(c.action) === -1) throw new AppError('BAD_REQUEST', '不能合併讀取：' + c.action);
        if (def.perm && !can(actor.role, def.perm)) throw new AppError(actor.loggedIn ? 'FORBIDDEN' : 'UNAUTHENTICATED');
        const req = { action: c.action, payload: c.payload || {} };
        return { ok: true, data: cachedResponse_(req, actor, function () { return def.handler(req.payload, actor); }) };
      } catch (e) {
        return toErrorResponse(e);
      }
    }),
  };
}
