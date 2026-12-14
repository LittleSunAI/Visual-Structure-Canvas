"use strict";
const path = require("node:path"), crypto = require("node:crypto"), { AtomicRevisionStore } = require("./atomic-revision-store");
const fail = (code, message) => Object.assign(new Error(message), { code });
const RESTART_HOLD = "Восстановлено после перезапуска; автоматическая досылка остановлена.";
class AdvisorMessageQueue {
    constructor(runtime) { this.runtime = runtime; this.running = new Set(); this.wakeups = new Set(); this.store = new AtomicRevisionStore({ filePath: path.join(runtime.dataRoot, "message-queue.json"), initialValue: () => ({ schemaVersion: 1, revision: 0, entries: [], paused: {}, completed: [], resumeAllowed: {} }), validate: value => Array.isArray(value.entries) && value.paused && typeof value.paused === "object" }); }
    key(item) { return item.role === "advisor" ? `advisor:${item.epoch}` : `analyst:${item.assignmentId}`; }
    async initialize() { await this.store.update(null, async value => { value.completed ||= []; value.resumeAllowed ||= {}; value.restartHolds ||= {}; for (const item of value.entries) {
        if (item.state === "sending"){
            const sameAddress=item.role==="advisor"&&!item.settingsBasis&&!item.questionId&&item.epoch===this.runtime.manifestStore?.value?.conversationEpoch&&item.sourceAccountGeneration===this.runtime.accountGeneration();
            const notDispatched=sameAddress&&await this.runtime.inputWasNotDispatched?.({inputId:item.id,accountGeneration:item.sourceAccountGeneration});
            item.state=notDispatched?"pending":"uncertain";
            if(notDispatched)item.nativeDispatchNotStarted=true;
        }
        const key=this.key(item);
        // Older versions saved this automatic hold without its provenance flag.
        if(value.paused[key]===RESTART_HOLD||value.paused[key]==="Codex остановлен."&&item.nativeDispatchNotStarted===true&&item.state==="pending")value.restartHolds[key]=true;
        if (!value.paused[key]){
            value.paused[key] = RESTART_HOLD;
            value.restartHolds[key]=true;
        }
    } return value; }); }
    async resumeRestartHold(){
        if(this.restartResume)return this.restartResume;
        this.restartResume=this.resumeConfirmedRestartHold().finally(()=>{this.restartResume=null;});
        return this.restartResume;
    }
    async resumeConfirmedRestartHold(){
        if(this.runtime.availability==="off")return;
        const settings=await this.runtime.settingsStore.get();
        if(!["codex","codex-wake"].includes(settings.conversationMode)||settings.codexEnabled===false)return;
        const manifest=await this.runtime.manifestStore.get();
        const account=this.runtime.accountGeneration(),key=`advisor:${manifest.conversationEpoch}`;
        const current=await this.store.get();
        if(!current.restartHolds?.[key]&&!current.connectionHolds?.[key])return;
        const items=current.entries.filter(item=>this.key(item)===key);
        const connectionHold=Boolean(current.connectionHolds?.[key]);
        const safe=item=>(!connectionHold||item.nativeDispatchNotStarted===true)&&item.state==="pending"&&item.sourceAccountGeneration===account&&
            (item.threadId==null||item.threadId===manifest.advisorThreadId)&&!item.settingsBasis&&!item.transferCommandId&&!item.questionId;
        if(!items.length||!items.every(safe))return;
        for(const item of items)if(item.projectId)await this.runtime.analysis.project(item.projectId);
        let resumed=false;
        const assertAddress=()=>{
            if(this.runtime.accountGeneration()!==account||this.runtime.manifestStore.value.conversationEpoch!==manifest.conversationEpoch)
                throw fail("ADVISOR_QUEUE_ADDRESS_CHANGED","Разговор или аккаунт изменился.");
        };
        await this.store.update(null,value=>{
            assertAddress();
            if((!value.restartHolds?.[key]&&!value.connectionHolds?.[key])||!value.entries.filter(item=>this.key(item)===key).every(safe))return value;
            delete value.restartHolds?.[key];
            delete value.connectionHolds?.[key];
            for(const item of value.entries.filter(item=>this.key(item)===key))delete item.connectionRetries;
            delete value.paused[key];
            resumed=true;
            return value;
        },{assertCurrent:assertAddress});
        if(!resumed)return;
        this.runtime.publish();
        void this.drain(key).catch(()=>{});
    }
    async list() { return this.store.get(); }
    async enqueue({ role = "advisor", assignmentId = null, text, projectId = null, clientMessageId = null, questionId = null, questionRevision = null,expectedEpoch=null,expectedAccountGeneration=null } = {}, captured=null) {
        await this.runtime.ensureInitialized();
        const message = String(text || "").trim();
        if (!message || message.length > (role === "analyst" ? 12000 : 100000) || !["advisor", "analyst"].includes(role))
            throw fail("ADVISOR_QUEUE_INVALID", "Введите сообщение и выберите Ассистента или Аналитика.");
        const manifest = await this.runtime.manifestStore.get(), entry = role === "analyst" ? await this.runtime.analysis.entry(assignmentId) : null,queuedAccount=expectedAccountGeneration??(role==="advisor"&&!captured?this.runtime.accountGeneration():null);
        if(expectedEpoch!==null&&(!Number.isSafeInteger(expectedEpoch)||role!=="advisor"||manifest.conversationEpoch!==expectedEpoch)||expectedAccountGeneration!==null&&(!Number.isSafeInteger(expectedAccountGeneration)||this.runtime.accountGeneration()!==expectedAccountGeneration))throw fail("ADVISOR_QUEUE_ADDRESS_CHANGED","Разговор или аккаунт записи изменился; реплика не перенаправлена.");
        const assertAddress=()=>{if(role==="advisor"&&(this.runtime.manifestStore.value.conversationEpoch!==manifest.conversationEpoch||queuedAccount!==null&&this.runtime.accountGeneration()!==queuedAccount)||expectedAccountGeneration!==null&&this.runtime.accountGeneration()!==expectedAccountGeneration)throw fail("ADVISOR_QUEUE_ADDRESS_CHANGED","Адрес изменился перед сохранением реплики.");};
        if(captured){await captured.assertCurrent();if(role!=='advisor'||manifest.conversationEpoch!==captured.epoch)throw fail('ADVISOR_QUEUE_ADDRESS_CHANGED','Разговор Ассистента изменился; материалы не перенаправляются.');}
        if (entry?.projectId)
            await this.runtime.analysis.project(entry.projectId);
        if (projectId && role === "advisor")
            await this.runtime.analysis.project(projectId);
        const item = { id: String(clientMessageId || crypto.randomUUID()), role, assignmentId: entry?.id || null, threadId: role === "analyst" ? entry.threadId || null : manifest.advisorThreadId, epoch: manifest.conversationEpoch, projectId: role === "advisor" ? projectId : entry.projectId, text: message, questionId, questionRevision, state: "pending", createdAt: new Date(this.runtime.clock()).toISOString() };
        if(captured){item.settingsBasis=captured.settingsBasis;if(captured.transferCommandId)item.transferCommandId=captured.transferCommandId;}
        if(queuedAccount!==null)item.sourceAccountGeneration=queuedAccount;
        const queue=await this.store.update(null, async value => { if(captured){await captured.assertCurrent();const current=await this.runtime.manifestStore.readReadonly();if(current.conversationEpoch!==item.epoch)throw fail('ADVISOR_QUEUE_ADDRESS_CHANGED','Разговор Ассистента изменился перед сохранением.');} const existing = [...value.entries, ...(value.completed || [])].find(e => e.id === item.id); if (existing) {
            if ((existing.textHash ? existing.textHash !== crypto.createHash("sha256").update(item.text).digest("hex") : existing.text !== item.text) || this.key(existing) !== this.key(item) || existing.projectId !== item.projectId || (existing.settingsBasis??null)!==(item.settingsBasis??null)||(existing.transferCommandId??null)!==(item.transferCommandId??null))
                throw fail("ADVISOR_QUEUE_CONFLICT", "Это сообщение уже принадлежит другому адресату или тексту.");
            return value;
        } if (value.entries.length >= 50)
            throw fail("ADVISOR_QUEUE_FULL", "В очереди уже 50 сообщений."); value.entries.push(item); return value; },{assertCurrent:assertAddress});
        if(role==="advisor"&&!captured){
            const accepted=queue.entries.find(entry=>entry.id===item.id);
            if(accepted)this.runtime.emit("message",{queuedInput:accepted,queueRevision:queue.revision,conversationEpoch:item.epoch,accountGeneration:queuedAccount});
            void this.resumeRestartHold().then(()=>this.drain(this.key(item))).catch(()=>{});
        }else void this.drain(this.key(item)).catch(()=>{});
        this.runtime.publish();
        return { queued: true, id: item.id };
    }
    async pause(key, reason,{preserve=false}={}) { await this.store.update(null, value => { if(!preserve||!value.paused[key]){value.paused[key] = reason;delete value.restartHolds?.[key];delete value.connectionHolds?.[key];} return value; }); this.runtime.publish(); }
    async settle(key, ok, reason) {
        // The active drain owns its error and durable sending receipt.
        if(this.running.has(key)){this.wakeups.add(key);return;}
        if(!ok)return this.pause(key,reason||"Очередь остановлена после ошибки или прерывания.",{preserve:true});
        void this.drain(key).catch(()=>{});
    }
    async control({ id, key, action } = {}) {
        if (!["resume", "remove"].includes(action))
            throw fail("ADVISOR_QUEUE_ACTION", "Неверное действие очереди.");
        await this.store.update(null, value => { if (action === "remove") {
            const item = value.entries.find(e => e.id === id);
            if (item?.state === "sending")
                throw fail("ADVISOR_QUEUE_BUSY", "Сообщение уже отправляется.");
            value.entries = value.entries.filter(e => e.id !== id);
        }
        else {
            if (value.entries.some(e => this.key(e) === key && e.state === "uncertain"))
                throw fail("ADVISOR_QUEUE_UNCERTAIN", "Исход отправки не подтверждён. Проверьте чат и удалите неопределённое сообщение; оно не будет повторено автоматически.");
            delete value.paused[key];
            delete value.restartHolds?.[key];
            delete value.connectionHolds?.[key];
            value.resumeAllowed ||= {};
            value.resumeAllowed[key] = true;
        } return value; });
        this.runtime.publish();
        if (action === "resume")
            void this.drain(key).catch(() => { });
        return { updated: true };
    }
    async drain(key) {
        if (this.running.has(key)) {
            this.wakeups.add(key);
            return;
        }
        this.running.add(key);
        try {
            while (true) {
                if(this.runtime.availability==="off")return;
                const current = await this.store.get(), item = current.entries.find(e => this.key(e) === key&&e.state!=="failed");
                if (!item || current.paused[key] || item.state !== "pending")
                    return;
                if (item.role === "advisor") {
                    if(item.settingsBasis&&((await require('./settings-basis').readonly(this.runtime)).basis!==item.settingsBasis||this.runtime.realtime?.state==='active'||['active','connecting'].includes(this.runtime.live?.state))){await this.pause(key,'Настройки или режим Ассистента изменились после передачи. Прежнее поручение автоматически не запускается.');return;}
                    item.transferCommandId||=this.runtime.chatTransfer?.commandForMessageReadonly(item)||null;
                    if(item.transferCommandId){if(!this.runtime.chatTransfer?.messageReadonly)throw fail('ADVISOR_TRANSFER_UNAVAILABLE','Native приёмник передачи ещё не готов.');if(!await this.runtime.chatTransfer.messageReadonly(item))return;}
                    const manifest = await this.runtime.manifestStore.get();
                    if (manifest.conversationEpoch !== item.epoch) {
                        await this.pause(key, "Разговор изменён; прежние сообщения не перенаправляются.");
                        return;
                    }
                    if(item.sourceAccountGeneration!==undefined&&this.runtime.accountGeneration()!==item.sourceAccountGeneration){await this.pause(key,"Аккаунт записи изменился; прежняя речь не отправляется другому аккаунту.");return;}
                    if (item.projectId)
                        await this.runtime.analysis.project(item.projectId);
                    if (this.runtime.busy || this.runtime.conversationChanging || this.runtime.resetting || ["active", "connecting"].includes(this.runtime.live.state))
                        return;
                }
                else {
                    const entry = await this.runtime.analysis.entry(item.assignmentId);
                    if (entry.projectId)
                        await this.runtime.analysis.project(entry.projectId);
                    if (!entry.threadId)
                        return;
                    if (!item.threadId) {
                        item.threadId=entry.threadId;
                        await this.store.update(null,value=>{const found=value.entries.find(e=>e.id===item.id);if(found&&!found.threadId)found.threadId=item.threadId;return value;});
                    }
                    if (entry.threadId !== item.threadId)
                        throw fail("ADVISOR_QUEUE_ADDRESS_CHANGED", "Адрес Аналитика изменился.");
                    if (this.runtime.analysis.active.has(entry.id) || ["preparing", "starting", "running", "unconfirmed"].includes(entry.state))
                        return;
                    if (["failed", "paused"].includes(entry.state) && !current.resumeAllowed?.[key]) {
                        await this.pause(key, "Аналитик остановлен; очередь ждёт явного продолжения.");
                        return;
                    }
                    if (item.questionId && (entry.pendingQuestion?.questionId !== item.questionId || entry.pendingQuestion?.questionRevision !== item.questionRevision || entry.pendingQuestion?.status !== "open")) {
                        await this.pause(key, "Вопрос изменился; сохранённый ответ не перенаправляется.");
                        return;
                    }
                    if (entry.pendingQuestion?.status === "open" && !item.questionId) {
                        await this.pause(key, "Аналитик ждёт адресный ответ на вопрос.");
                        return;
                    }
                }
                await this.store.update(null, value => { const found = value.entries.find(e => e.id === item.id); if (!found || value.paused[key])
                    return value; found.state = "sending"; delete found.nativeDispatchNotStarted; delete value.resumeAllowed?.[key]; return value; });
                this.runtime.publish();
                const claimed = (await this.store.get()).entries.find(e => e.id === item.id);
                if (claimed?.state !== "sending")
                    return;
                try {
                    if (item.role === "advisor")
                        await this.runtime.sendText({ clientMessageId: item.id, text: item.text, projectId: item.projectId, queueKey: key, queuedAt:item.settingsBasis||item.transferCommandId?null:item.createdAt, capturedSettingsBasis:item.settingsBasis||null,capturedTransferCommandId:item.transferCommandId||null,capturedEpoch:item.epoch,capturedAccountGeneration:item.sourceAccountGeneration??null });
                    else {
                        await this.runtime.sendRoleMessage({ ...item, text: item.text });
                        const active = this.runtime.analysis.active.get(item.assignmentId);
                        if (active)
                            await active.completion;
                        const latest = await this.runtime.analysis.entry(item.assignmentId);
                        if (["paused", "failed", "unconfirmed", "running", "starting"].includes(latest.state))
                            throw fail("ADVISOR_QUEUE_TURN_UNCONFIRMED", latest.error || "Завершение хода Аналитика не подтверждено.");
                    }
                    await this.store.update(null, value => { value.entries = value.entries.filter(e => e.id !== item.id); value.completed = [...(value.completed || []), { id: item.id, role: item.role, epoch: item.epoch, assignmentId: item.assignmentId, projectId: item.projectId, ...(item.settingsBasis?{settingsBasis:item.settingsBasis}:{}),...(item.transferCommandId?{transferCommandId:item.transferCommandId}:{}), textHash: crypto.createHash("sha256").update(item.text).digest("hex") }].slice(-500); return value; });
                    this.runtime.publish();
                }
                catch (error) {
                    // Retry only a proven pre-dispatch transport failure. Unknown outcomes,
                    // transfers, limits and explicit pauses never enter this branch.
                    const notSent=!error.nativeEffectUnknown&&["nativeDispatchNotStarted","nativeNotDispatched","rpcNotSent"].some(flag=>error[flag]===true);
                    const reconnectable=item.role==="advisor"&&!item.settingsBasis&&!item.transferCommandId&&!item.questionId&&notSent&&["process_stopped","process_exited","CONNECTION_CLOSED"].includes(error.code);
                    if(reconnectable&&(item.connectionRetries||0)<2){
                        let retry=false;
                        await this.store.update(null,value=>{const found=value.entries.find(e=>e.id===item.id);if(found&&!value.paused[key]){found.state="pending";found.nativeDispatchNotStarted=true;found.connectionRetries=(found.connectionRetries||0)+1;retry=true;}return value;});
                        if(retry){
                            try{await this.runtime.connectionService.reconnect();this.runtime.publish();continue;}
                            catch(reconnectError){error.message=reconnectError.userMessage||reconnectError.message;}
                        }
                    }
                    const localFailure=error.nativeTerminalConfirmed===true&&!/limit|quota|usage|rate|лимит/iu.test(String(error.code||"")+" "+error.message)&&!["turn_interrupted","OPERATION_STOPPED"].includes(error.code);
                    await this.store.update(null, value => { const found = value.entries.find(e => e.id === item.id); if (found) {
                        const notDispatched=!error.nativeEffectUnknown&&["nativeDispatchNotStarted","nativeNotDispatched","rpcNotSent","rpcRequestRejected"].some(flag=>error[flag]===true);
                        found.state = localFailure?"failed":notDispatched?"pending":"uncertain";
                        if(notDispatched)found.nativeDispatchNotStarted=true;
                        if(reconnectable&&notDispatched&&!value.paused[key]){value.connectionHolds||={};value.connectionHolds[key]=true;}
                        found.error = error.userMessage || error.message;
                    } if(!localFailure&&!value.paused[key]&&error.code!=="ADVISOR_DISABLED")value.paused[key] = error.userMessage || error.message; return value; });
                    this.runtime.publish();
                    if(localFailure)continue;
                    return;
                }
            }
        }
        catch (error) {
            await this.pause(key, error.message);
        }
        finally {
            this.running.delete(key);
            if (this.wakeups.delete(key))
                void this.drain(key).catch(() => { });
        }
    }
}
module.exports = { AdvisorMessageQueue };

