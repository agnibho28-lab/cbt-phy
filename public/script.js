"use strict";

let questions = [];
let sections = [];
let examDuration = 5400;
let totalSeconds = 5400;
let currentEmail = "";
let currentTestId = "";
let currentTestTitle = "";
let pendingTestId = "";
let portalTests = [];
let publishedResults = [];
let browserNotificationPollTimer = null;
let browserNotificationVisibilityBound = false;
let submissionInFlight = false;
let current = 0;
let submitted = false;
let userAnswers = [];
let markedForReview = [];
let visited = [];
let timerInterval = null;

/* PROCTORING (live camera / microphone / screen share) */
let proctorState = {
    email: "",
    active: false,
    cameraStream: null,
    audioStream: null,
    screenStream: null,
    heartbeatTimer: null,
    afterSetup: null,
    cameraDenied: false,
    audioDenied: false
};

/* Screen capture is started only from the student's explicit Share Screen click. */
let proctoringMode = "mandatory";

/* ========================================= */
/* CONTENT RENDERER - Images & Tables */
/* ========================================= */

function renderQuestionContent(text, images, tables, appendUnplacedAssets = true, assetReferenceText = text){
    let result = String(text || "");
    if(assetReferenceText === undefined || assetReferenceText === null) assetReferenceText = result;
    
    // Replace [table:N] with actual table HTML
    if(tables && tables.length > 0){
        tables.forEach(tbl => {
            const placeholder = `[table:${tbl.id}]`;
            if(result.includes(placeholder)){
                const tableHtml = buildQuizTableHtml(tbl);
                result = result.split(placeholder).join(tableHtml);
            }
        });
    }
    
    // Replace [img:N] with actual image HTML
    if(images && images.length > 0){
        images.forEach(img => {
            const placeholder = `[img:${img.id}]`;
            if(result.includes(placeholder)){
                const imgHtml = `<img src="${img.src}" alt="${img.alt || ''}" class="question-image" loading="lazy" decoding="async" style="${getQuestionImageStyle(img, false)}">`;
                result = result.split(placeholder).join(imgHtml);
            }
        });
    }
    
    // Append unplaced images at the end
    if(appendUnplacedAssets && images && images.length > 0){
        images.forEach(img => {
            const placeholder = `[img:${img.id}]`;
            if(!assetReferenceText.includes(placeholder)){
                result += `<img src="${img.src}" alt="${img.alt || ''}" class="question-image" loading="lazy" decoding="async" style="${getQuestionImageStyle(img, img.layout !== "inline")}">`;
            }
        });
    }
    
    // Append unplaced tables at the end
    if(appendUnplacedAssets && tables && tables.length > 0){
        tables.forEach(tbl => {
            const placeholder = `[table:${tbl.id}]`;
            if(!assetReferenceText.includes(placeholder)){
                result += buildQuizTableHtml(tbl);
            }
        });
    }

    // Questions imported from HTML can contain ordinary tables instead of the
    // visual editor's [table:id] assets. Give those tables the same readable
    // layout so their cells don't collapse together in the test.
    result = styleUnmanagedQuestionTables(result);
    
    // Convert newlines to <br> tags so multi-line text renders properly in HTML
    result = result.replace(/\n/g, '<br>');
    
    return result;
}

function styleUnmanagedQuestionTables(html){
    if(!html || !/<table\b/i.test(html)) return html;
    const template = document.createElement("template");
    template.innerHTML = html;
    template.content.querySelectorAll("table:not(.question-data-table):not(.preview-data-table):not(.visual-inline-table)").forEach(table => {
        table.classList.add("question-data-table");
        table.style.borderCollapse = "collapse";
        table.style.borderSpacing = "0";
        table.style.margin = "0";
        table.querySelectorAll("th, td").forEach(cell => {
            cell.style.border = "1px solid var(--question-table-border, #667085)";
            cell.style.padding = "8px 12px";
            cell.style.textAlign = "center";
            cell.style.minWidth = "48px";
            if(cell.tagName === "TH"){
                cell.style.backgroundColor = "var(--question-table-header, #e3f2fd)";
                cell.style.fontWeight = "bold";
            }
        });
        if(!table.parentElement || !table.parentElement.classList.contains("question-table-wrap")){
            const wrapper = document.createElement("div");
            wrapper.className = "question-table-wrap";
            wrapper.style.margin = "10px 0";
            wrapper.style.maxWidth = "100%";
            wrapper.style.overflowX = "auto";
            table.parentNode.insertBefore(wrapper, table);
            wrapper.appendChild(table);
        }
    });
    return template.innerHTML;
}

function getQuestionImageStyle(image, forceBlock){
    const width = Number(image && image.width);
    const widthStyle = Number.isFinite(width) ? `${Math.max(20, Math.min(100, width))}%` : 'auto';
    const inline = image && image.layout === "inline" && !forceBlock;
    const alignment = image && ['left', 'center', 'right'].includes(image.alignment) ? image.alignment : 'left';
    const margin = inline ? '4px 1% 8px' : (alignment === 'center' ? '6px auto' : (alignment === 'right' ? '6px 0 6px auto' : '6px auto 6px 0'));
    const display = inline ? 'inline-block' : (forceBlock || alignment !== 'left' ? 'block' : 'inline-block');
    return `width:${widthStyle};max-width:100%;height:auto;border-radius:6px;margin:${margin};display:${display};vertical-align:middle`;
}

function waitForPaperImages(doc){
    var images = Array.from((doc && doc.images) || []);
    return Promise.all(images.map(function(image){
        return new Promise(function(resolve){
            var settled = false;
            var timeout = setTimeout(settle, 10000);
            function settle(){
                if(settled) return;
                settled = true;
                clearTimeout(timeout);
                resolve();
            }
            function loaded(){
                if(typeof image.decode === "function") image.decode().then(settle, settle);
                else settle();
            }
            if(image.complete) loaded();
            else {
                image.addEventListener("load", loaded, {once:true});
                image.addEventListener("error", settle, {once:true});
            }
        });
    }));
}

function buildQuizTableHtml(tbl){
    if(!tbl || !tbl.headers) return "";
    const inline = tbl.layout === "inline";
    const width = Number(tbl.width);
    const hasWidth = Number.isFinite(width) && width >= 20 && width <= 100;
    const wrapperWidth = inline ? "width:" + (hasWidth ? width : 48) + "%;" : (hasWidth ? "width:" + width + "%;" : "");
    const wrapperDisplay = inline ? "inline-block" : "block";
    const tableWidth = inline || hasWidth ? "100%" : "auto";
    const minWidth = inline ? "0" : "200px";
    let html = '<div class="question-table-wrap" style="display:' + wrapperDisplay + ';vertical-align:top;' + wrapperWidth + 'margin:10px 1% 10px 0;overflow-x:auto"><table class="question-data-table" style="border-collapse:collapse;width:' + tableWidth + ';min-width:' + minWidth + ';margin:0">';
    if(tbl.caption){
        html += `<caption style="font-size:12px;color:#666;font-style:italic;margin-bottom:4px">${escHtml(tbl.caption)}</caption>`;
    }
    html += '<thead><tr>';
    tbl.headers.forEach(h => {
        html += `<th style="border:1px solid var(--question-table-border, #667085);padding:8px 12px;background:var(--question-table-header, #e3f2fd);font-weight:bold;text-align:center;font-size:13px">${escHtml(h)}</th>`;
    });
    html += '</tr></thead><tbody>';
    if(tbl.rows){
        tbl.rows.forEach(row => {
            html += '<tr>';
            row.forEach(cell => {
            html += `<td style="border:1px solid var(--question-table-border, #667085);padding:8px 12px;text-align:center;font-size:13px">${escHtml(cell)}</td>`;
            });
            html += '</tr>';
        });
    }
    html += '</tbody></table></div>';
    return html;
}

function escHtml(str){
    if(!str) return "";
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');
}

function getInlineResultImageLookup(questionData){
    const bySrc = new Map();
    const byIndex = [];
    (questionData || []).forEach(function(question){
        (question.images || []).forEach(function(image){
            const src = String(image.src || "");
            if(!/^data:image\//i.test(src) || bySrc.has(src)) return;
            bySrc.set(src, byIndex.length);
            byIndex.push(src);
        });
    });
    return {bySrc: bySrc, byIndex: byIndex};
}

function compactReviewHtmlForStorage(reviewHtml, questionData){
    const html = String(reviewHtml || "");
    if(!/src="data:image\//i.test(html)) return reviewHtml;
    const lookup = getInlineResultImageLookup(questionData);
    if(lookup.byIndex.length === 0) return html;
    return html.replace(/src="([^"]+)"/g, function(attribute, src){
        const imageIndex = lookup.bySrc.get(src);
        return imageIndex === undefined ? attribute : 'data-cbt-image="' + imageIndex + '"';
    });
}

function restoreResultReviewImages(review){
    if(!review) return;
    const sources = window.__resultImageSources || [];
    review.querySelectorAll("img[data-cbt-image]").forEach(function(image){
        const src = sources[Number(image.getAttribute("data-cbt-image"))];
        if(!src) return;
        image.setAttribute("src", src);
        image.removeAttribute("data-cbt-image");
    });
}

/* ========================================= */
/* SECTION / SUBSECTION HELPERS */
/* ========================================= */

function getQuestionSection(index){
    const q = questions[index];
    if(!q) return null;
    return sections.find(s => s.id === q.sectionId) || null;
}

function getQuestionSubsection(index){
    const q = questions[index];
    if(!q) return null;
    const sec = getQuestionSection(index);
    if(!sec) return null;
    const subs = getSectionSubsections(sec);
    return subs.find(sub => sub.id === (q.subsection || q.type)) || null;
}

/* LOAD DATA FROM SERVER */

async function loadQuestionsFromServer(){
    await loadPortalData();
}

function getProgressKey(email, testId){
    return "progress_" + String(email || currentEmail).toLowerCase() + "_" + String(testId || currentTestId);
}

function questionProgressId(question, index){
    return question && question.id != null ? String(question.id) : "question-index-" + index;
}

function remapSavedProgress(savedProgress, legacyQuestionOrder, questionList){
    if(!savedProgress) return savedProgress;
    try{
        var data = JSON.parse(savedProgress);
        var targetIds = questionList.map(questionProgressId);
        var sourceIds = Array.isArray(data.questionIds) ? data.questionIds.map(String) :
            (Array.isArray(legacyQuestionOrder) ? legacyQuestionOrder.map(String) : targetIds.slice());
        var oldAnswers = Array.isArray(data.answers) ? data.answers : [];
        var oldReview = Array.isArray(data.review) ? data.review : [];
        var answerById = new Map();
        var reviewById = new Map();
        sourceIds.forEach(function(id, index){
            if(index < oldAnswers.length) answerById.set(id, oldAnswers[index]);
            if(index < oldReview.length) reviewById.set(id, oldReview[index]);
        });
        var previousQuestionId = sourceIds[Number(data.current) || 0];
        data.answers = targetIds.map(function(id){return answerById.has(id) ? answerById.get(id) : null;});
        data.review = targetIds.map(function(id){return reviewById.has(id) ? !!reviewById.get(id) : false;});
        var newCurrent = targetIds.indexOf(String(previousQuestionId));
        data.current = newCurrent >= 0 ? newCurrent : Math.min(Math.max(0, Number(data.current) || 0), Math.max(0, targetIds.length - 1));
        data.questionIds = targetIds;
        return JSON.stringify(data);
    }catch(error){
        return savedProgress;
    }
}

function showPortalPage(page){
    document.querySelectorAll(".portal-tab").forEach(function(tab){tab.classList.toggle("active", tab.dataset.page === page);});
    document.querySelectorAll(".portal-page").forEach(function(section){section.classList.toggle("active", section.id === "portal-" + page);});
    if(page === "notifications") loadPortalNotifications();
}

async function loadPortalData(){
    var list = document.getElementById("availableTests");
    if(list) list.innerHTML = '<div class="portal-empty">Loading tests…</div>';
    try{
        var response = await fetch("/api/public/tests");
        if(!response.ok) throw new Error("Could not load tests");
        portalTests = await response.json();
        renderAvailableTests();
        await loadPortalNotifications();
    }catch(error){
        console.error("Portal load error", error);
        if(list) list.innerHTML = '<div class="portal-empty">Tests could not be loaded. Refresh the page and try again.</div>';
    }
}

function renderAvailableTests(){
    var list = document.getElementById("availableTests");
    if(!list) return;
    if(!portalTests.length){list.innerHTML = '<div class="portal-empty">No tests are available yet.</div>';return;}
    list.innerHTML = portalTests.map(function(test){
        var submitted = !!test.submitted;
        var open = test.status === "open";
        var status = submitted ? "Response submitted" : (open ? "Open" : "Closed");
        var action = submitted ? "Submitted" : (open ? "Start test" : "Closed");
        var disabled = !open || submitted ? " disabled" : "";
        var id = encodeURIComponent(String(test.id));
        return '<article class="portal-card"><div class="portal-card-top"><span class="portal-status ' + (submitted ? "submitted" : (open ? "open" : "closed")) + '">' + status + '</span><span>' + Number(test.questionCount || 0) + ' questions</span></div><h3>' + escHtml(test.title || "Test") + '</h3><p>' + escHtml(test.description || "") + '</p><div class="portal-card-bottom"><span>' + Math.max(1, Math.round((Number(test.examDuration) || 5400) / 60)) + ' minutes</span><button class="btn-primary" type="button" onclick="beginTestPrompt(decodeURIComponent(\'' + id + '\'))"' + disabled + '>' + action + '</button></div></article>';
    }).join("");
}

async function loadPortalNotifications(){
    var container = document.getElementById("studentNotifications");
    if(!container) return;
    try{
        var response = await fetch("/api/public/notifications");
        var items = await response.json();
        processBrowserNotifications(items);
        if(!items.length){container.innerHTML = '<div class="portal-empty">No notifications yet.</div>';return;}
        container.innerHTML = items.map(function(item){
            var labels = {result:"Result published", "answer-key":"Answer key published", "question-paper":"Question paper published", test:"Test available"};
            var action = "";
            if(item.type === "result") action = '<a class="btn-primary" href="' + escHtml(item.url || "/results") + '">' + escHtml(item.actionLabel || "View result") + '</a>';
            else if(item.type === "answer-key" || item.type === "question-paper"){
                var paperMode = item.type === "answer-key" ? "answer-key" : "paper";
                var actionLabel = item.type === "answer-key" ? "Download answer key PDF" : "Download question paper PDF";
                action = '<button class="btn-primary" type="button" onclick="downloadPublishedPaper(\'' + paperMode + '\',\'' + escHtml(String(item.testId)) + '\')">' + actionLabel + '</button>';
            }
            return '<article class="portal-card notification-card"><span class="portal-status open">' + (labels[item.type] || "Notification") + '</span><h3>' + escHtml(item.message || item.title) + '</h3><p>' + (item.at ? new Date(item.at).toLocaleString() : "") + '</p>' + (action ? '<div class="portal-card-bottom">' + action + '</div>' : '') + '</article>';
        }).join("");
    }catch(error){container.innerHTML = '<div class="portal-empty">Notifications could not be loaded.</div>';}
}

function updateBrowserNotificationPrompt(){
    var prompt = document.getElementById("browserNotificationPrompt");
    var status = document.getElementById("browserNotificationStatus");
    var button = document.getElementById("browserNotificationButton");
    if(!prompt || !status || !button) return;
    prompt.classList.remove("is-enabled");
    if("Notification" in window && Notification.permission === "granted"){
        prompt.hidden = true;
        return;
    }
    prompt.hidden = false;
    if(!("Notification" in window)){
        status.textContent = "This browser does not support desktop notifications.";
        button.hidden = true;
    }else if(Notification.permission === "denied"){
        status.textContent = "Notifications are blocked. Allow them for this site in your browser settings.";
        button.textContent = "Blocked in browser";
        button.disabled = true;
    }else{
        status.textContent = "Get alerts when tests, answer keys, and results are published.";
        button.textContent = "Enable notifications";
        button.disabled = false;
        button.hidden = false;
    }
}

async function requestBrowserNotifications(){
    if(!("Notification" in window)){
        updateBrowserNotificationPrompt();
        return;
    }
    if(Notification.permission === "default"){
        try{await Notification.requestPermission();}
        catch(error){console.warn("Browser notification permission was not granted", error);}
    }
    updateBrowserNotificationPrompt();
    if(Notification.permission === "granted"){
        try{new Notification("CBT notifications enabled", {body:"You’ll be notified when new tests, answer keys, or results are published."});}
        catch(error){console.warn("Could not display the notification confirmation", error);}
    }
}

function processBrowserNotifications(items){
    if(!Array.isArray(items)) return;
    var seen = {initialized:false, ids:[]};
    try{
        var stored = JSON.parse(localStorage.getItem("cbt_browser_notification_seen") || "null");
        if(stored && Array.isArray(stored.ids)) seen = {initialized:!!stored.initialized, ids:stored.ids.map(String)};
    }catch(error){}
    var seenIds = new Set(seen.ids);
    if(seen.initialized && "Notification" in window && Notification.permission === "granted"){
        items.forEach(function(item){
            var id = String(item.id || "");
            if(!id || seenIds.has(id)) return;
            var typeTitles = {test:"New test available", "question-paper":"Question paper published", "answer-key":"Answer key published", result:"Results published"};
            try{
                var notice = new Notification(typeTitles[item.type] || "CBT update", {body:item.message || item.title || "There is a new update.", tag:id});
                notice.onclick = function(){
                    window.focus();
                    if(item.url) window.location.href = item.url;
                    notice.close();
                };
            }catch(error){console.warn("Could not display a browser notification", error);}
        });
    }
    items.forEach(function(item){if(item.id) seenIds.add(String(item.id));});
    try{
        localStorage.setItem("cbt_browser_notification_seen", JSON.stringify({initialized:true, ids:Array.from(seenIds).slice(-250)}));
    }catch(error){}
}

async function pollBrowserNotifications(){
    try{
        var response = await fetch("/api/public/notifications");
        if(response.ok) processBrowserNotifications(await response.json());
    }catch(error){}
}

function initializeBrowserNotifications(){
    if(!document.getElementById("browserNotificationPrompt")) return;
    updateBrowserNotificationPrompt();
    if(!browserNotificationPollTimer) browserNotificationPollTimer = setInterval(pollBrowserNotifications, 60000);
    if(!browserNotificationVisibilityBound){
        document.addEventListener("visibilitychange", function(){if(!document.hidden) pollBrowserNotifications();});
        browserNotificationVisibilityBound = true;
    }
    pollBrowserNotifications();
}

async function loadResultTests(){
    var select = document.getElementById("resultTestSelect");
    if(!select) return;
    select.innerHTML = '<option value="">Loading tests…</option>';
    try{
        var response = await fetch("/api/public/tests");
        if(!response.ok) throw new Error("Tests could not be loaded");
        portalTests = await response.json();
        select.innerHTML = '<option value="">Choose a test…</option>' + portalTests.map(function(test){
            return '<option value="' + escHtml(String(test.id)) + '">' + escHtml(test.title || "Test") + '</option>';
        }).join("");
        var requestedId = new URLSearchParams(location.search).get("testId") || "";
        if(requestedId && portalTests.some(function(test){return String(test.id) === requestedId;})) select.value = requestedId;
        onResultTestChange();
    }catch(error){
        select.innerHTML = '<option value="">Tests could not be loaded</option>';
        var container = document.getElementById("studentResults");
        if(container) container.innerHTML = '<div class="portal-empty">Tests could not be loaded. Refresh the page and try again.</div>';
    }
}

function onResultTestChange(){
    var select = document.getElementById("resultTestSelect");
    var actions = document.getElementById("resultPaperActions");
    var container = document.getElementById("studentResults");
    var test = select && portalTests.find(function(item){return String(item.id) === String(select.value);});
    if(actions){
        actions.hidden = !test || (!test.questionPaperPublished && !test.answerKeyPublished);
        actions.innerHTML = !test ? "" :
            (test.questionPaperPublished ? '<button class="btn-secondary" type="button" onclick="downloadPublishedPaper(\'paper\')">📄 Download question paper PDF</button>' : "") +
            (test.answerKeyPublished ? '<button class="btn-primary" type="button" onclick="downloadPublishedPaper(\'answer-key\')">📄 Download question paper with answer key</button>' : "");
    }
    if(container) container.innerHTML = test ? '<div class="portal-empty">Enter your email and choose Find results to check this test.</div>' : '<div class="portal-empty">Choose a test and enter your email to find published results.</div>';
    publishedResults = [];
}

async function downloadPublishedPaper(mode, testId){
    var select = document.getElementById("resultTestSelect");
    testId = String(testId || (select && select.value) || "");
    if(!testId){alert("Choose a test first.");return;}
    var paperWindow = window.open("", "_blank");
    if(!paperWindow){alert("Allow pop-ups to open the printable question paper.");return;}
    paperWindow.document.write("<!doctype html><html><head><title>Preparing question paper…</title></head><body style='font:16px Arial;padding:30px'>Preparing question paper…</body></html>");
    try{
        var response = await fetch("/api/public/tests/" + encodeURIComponent(testId) + "/paper?mode=" + encodeURIComponent(mode));
        var paper = await response.json();
        if(!response.ok) throw new Error(paper.error || "This paper is not published");
        var sectionMap = {};
        (paper.sections || []).forEach(function(section){sectionMap[String(section.id)] = section.name;});
        var grouped = {};
        (paper.questions || []).forEach(function(question){
            var sid = String(question.sectionId || "unassigned");
            if(!grouped[sid]) grouped[sid] = [];
            grouped[sid].push(question);
        });
        var sectionIds = (paper.sections || []).map(function(section){return String(section.id);}).filter(function(id){return grouped[id];});
        Object.keys(grouped).forEach(function(id){if(!sectionIds.includes(id)) sectionIds.push(id);});
        var number = 0;
        var content = sectionIds.map(function(sectionId){
            var title = sectionMap[sectionId] || (sectionId === "unassigned" ? "Questions" : "Section " + sectionId);
            var questionsHtml = grouped[sectionId].map(function(question){
                number++;
                var reference = [question.question || ""].concat(question.options || []).join("\n");
                var html = '<article class="paper-question"><h3>Q' + number + '</h3><div>' + renderQuestionContent(question.question || "", question.images || [], question.tables || [], true, reference) + '</div>';
                if(Array.isArray(question.options) && question.options.length){
                    html += '<ol class="paper-options" type="A">' + question.options.map(function(option,index){
                        var correct = question.type === "multi" ? Array.isArray(question.answer) && question.answer.includes(index) : question.answer === index;
                        return '<li' + (mode === "answer-key" && correct ? ' class="answer-key-correct"' : '') + '>' + renderQuestionContent(option || "", question.images || [], question.tables || [], false, reference) + (mode === "answer-key" && correct ? ' <strong class="correct answer-key-badge">✓ Correct</strong>' : "") + '</li>';
                    }).join("") + '</ol>';
                }
                if(question.type === "numerical" || question.type === "integer") html += mode === "answer-key" ? '<p class="correct">Answer: ' + escHtml(String(question.answer == null ? "" : question.answer)) + '</p>' : '<p>Answer: ________________________</p>';
                return html + '</article>';
            }).join("");
            return '<section><h2>' + escHtml(title) + '</h2>' + questionsHtml + '</section>';
        }).join("");
        var docTitle = paper.title + (mode === "answer-key" ? " — Answer Key" : " — Question Paper");
        paperWindow.document.open();
        paperWindow.document.write('<!doctype html><html><head><meta charset="utf-8"><title>' + escHtml(docTitle) + '</title><script>window.MathJax={tex:{inlineMath:[["\\\\(","\\\\)"]]}};<\/script><script defer src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js"><\/script><style>*{box-sizing:border-box}body{font:14px Arial,sans-serif;color:#222;line-height:1.65;padding:24px 34px}h1{text-align:center;font-size:22px;margin:0 0 20px}h2{color:#245c9a;border-bottom:2px solid #245c9a;padding-bottom:5px;margin:24px 0 12px}h3{font-size:14px;margin:0 0 7px}.paper-question{margin:0 0 22px;break-inside:avoid}.paper-options{padding-left:28px}.paper-options li{padding:3px 0}.paper-options li.answer-key-correct{color:#188038!important;font-weight:700!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}.correct{color:#188038!important}.answer-key-badge{white-space:nowrap}.paper-question img{max-width:100%;height:auto}.paper-question table{border-collapse:collapse}.paper-question td,.paper-question th{border:1px solid #aaa;padding:5px 8px}@page{size:A4;margin:15mm}@media print{body{padding:0}}</style></head><body><h1>' + escHtml(docTitle) + '</h1>' + content + '</body></html>');
        paperWindow.document.close();
        var tries = 0;
        function printAfterImages(){
            waitForPaperImages(paperWindow.document).then(function(){
                setTimeout(function(){if(!paperWindow.closed) paperWindow.print();},100);
            });
        }
        function printWhenReady(){
            if(paperWindow.closed) return;
            var math = paperWindow.MathJax;
            if(math && typeof math.typesetPromise === "function"){
                Promise.resolve(math.startup && math.startup.promise).then(function(){return math.typesetPromise();}).then(printAfterImages).catch(printAfterImages);
            }else if(tries++ < 60) setTimeout(printWhenReady,150);
            else printAfterImages();
        }
        setTimeout(printWhenReady,100);
    }catch(error){
        paperWindow.close();
        alert(error.message || "Could not prepare the question paper.");
    }
}

async function loadStudentResults(){
    var container = document.getElementById("studentResults");
    if(!container) return;
    var testId = (document.getElementById("resultTestSelect").value || "").trim();
    if(!testId){container.innerHTML = '<div class="portal-empty">Choose a test before looking up results.</div>';return;}
    var email = (document.getElementById("emailInput").value || "").trim().toLowerCase();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
        container.innerHTML = '<div class="portal-empty">Enter a valid email address above to find published results.</div>';return;
    }
    container.innerHTML = '<div class="portal-empty">Looking up published results…</div>';
    try{
        var response = await fetch("/api/public/results?email=" + encodeURIComponent(email) + "&testId=" + encodeURIComponent(testId));
        var results;
        try{results = await response.json();}
        catch(parseError){results = {error:"The server returned HTTP " + response.status};}
        if(!response.ok) throw new Error(results.error || "Lookup failed");
        publishedResults = results;
        if(!results.length){
            var selectedTest = portalTests.find(function(test){return String(test.id) === testId;});
            container.innerHTML = '<div class="portal-empty">' + (selectedTest && !selectedTest.resultsPublished ? 'Results for this test have not been published yet.' : 'No published result was found for this email and test.') + '</div>';return;
        }
        container.innerHTML = results.map(function(result,index){
            return '<article class="portal-card"><div class="portal-card-top"><span class="portal-status open">Published</span><span>' + escHtml(result.publishedAt ? new Date(result.publishedAt).toLocaleDateString() : "") + '</span></div><h3>' + escHtml(result.testTitle || "Test") + '</h3><p>Score <strong>' + escHtml(String(result.score)) + ' / ' + escHtml(String(result.maxMarks)) + '</strong> · ' + escHtml(String(result.percentage)) + '% · ' + escHtml(result.timeTaken || "") + '</p><div class="portal-card-bottom"><span>' + escHtml(String(result.attempted || 0)) + ' of ' + escHtml(String(result.totalQuestions || 0)) + ' attempted</span><button class="btn-primary" type="button" onclick="viewPublishedResult(' + index + ')">View result & question paper</button></div></article>';
        }).join("");
    }catch(error){container.innerHTML = '<div class="portal-empty">Results could not be loaded: ' + escHtml(error.message || "Please try again.") + '</div>';}
}

function viewPublishedResult(index){
    var result = publishedResults[index];
    if(!result) return;
    var qData = result.questions || [];
    var sectionsData = result.sectionsData || [];
    var reviewHTML = "";
    qData.forEach(function(q,i){
        var response = result.answers[i];
        var grade = result.questionResults[i] || {status:"UNANSWERED", marks:0, totalMarks:0};
        var answerText = "Not Answered";
        if(q.type === "single" && response != null) answerText = String.fromCharCode(65 + Number(response));
        else if(q.type === "multi" && Array.isArray(response) && response.length) answerText = response.map(function(value){return String.fromCharCode(65 + Number(value));}).join(", ");
        else if((q.type === "numerical" || q.type === "integer") && response != null && response !== "") answerText = escHtml(String(response));
        var correctText = q.type === "single" ? String.fromCharCode(65 + Number(q.answer)) : q.type === "multi" ? (Array.isArray(q.answer) ? q.answer : []).map(function(value){return String.fromCharCode(65 + Number(value));}).join(", ") : escHtml(String(q.answer));
        var optionHtml = "";
        if(Array.isArray(q.options)) optionHtml = '<div class="review-options">' + q.options.map(function(option,oi){
            var correct = q.type === "multi" ? (Array.isArray(q.answer) && q.answer.includes(oi)) : q.answer === oi;
            return '<div class="review-option' + (correct ? ' correctOption' : '') + '">' + String.fromCharCode(65 + oi) + '. ' + renderQuestionContent(option, q.images || [], q.tables || [], false) + (correct ? ' <span class="correct-badge">✓ Correct</span>' : '') + '</div>';
        }).join("") + '</div>';
        reviewHTML += '<div class="review"><h3>Q' + (i+1) + '</h3><div class="review-question-text">' + renderQuestionContent(q.question, q.images || [], q.tables || [], true, [q.question].concat(q.options || []).join("\\n")) + '</div>' + optionHtml + '<div class="review-details"><p><b>Status:</b> ' + escHtml(grade.status) + '</p><p><b>Your answer:</b> ' + answerText + '</p><p><b>Correct answer:</b> ' + correctText + '</p><p><b>Marks:</b> ' + escHtml(String(grade.marks)) + ' / ' + escHtml(String(grade.totalMarks)) + '</p></div></div>';
    });
    var breakdown = "";
    Object.keys(result.sectionMarks || {}).forEach(function(id){
        var section = result.sectionMarks[id];
        breakdown += '<div class="sec-breakdown"><div class="sec-breakdown-header"><span class="sec-name">' + escHtml(section.name) + '</span><span class="sec-score">' + escHtml(String(section.total)) + ' / ' + escHtml(String(section.max)) + '</span></div></div>';
    });
    openResultPage(result.testTitle || "Published Result", result.email, result.totalQuestions, result.attempted, result.score, result.maxMarks, result.percentage, result.timeTaken, reviewHTML, breakdown, qData, sectionsData, result.testId);
}

function beginTestPrompt(testId){
    pendingTestId = String(testId || "");
    var portalMessage = document.getElementById("portalMessage");
    if(portalMessage){
        portalMessage.textContent = "";
        portalMessage.classList.remove("submission-success-message");
    }
    document.getElementById("studentEmailError").textContent = "";
    document.getElementById("studentEmailPrompt").style.display = "flex";
    document.getElementById("emailInput").focus();
}

function cancelTestStart(){
    document.getElementById("studentEmailPrompt").style.display = "none";
    pendingTestId = "";
}

function confirmTestStart(){
    var email = (document.getElementById("emailInput").value || "").trim();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
        document.getElementById("studentEmailError").textContent = "Enter a valid email address to continue.";
        document.getElementById("emailInput").focus();
        return;
    }
    var testId = pendingTestId;
    document.getElementById("studentEmailPrompt").style.display = "none";
    document.getElementById("studentEmailError").textContent = "";
    startQuiz(testId);
}

function saveProgress(){

    if(currentEmail==="")
        return;

    const progressData = {

        answers:userAnswers,

        questionIds:questions.map(questionProgressId),

        review:markedForReview,

        time:totalSeconds,

        current:current
    };

    localStorage.setItem(

        getProgressKey(),

        JSON.stringify(progressData)
    );
}

/* ========================================= */
/* LOGIN SYSTEM */
/* ========================================= */

async function startQuiz(){
    const email = (document.getElementById("emailInput").value || "").trim().toLowerCase();
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const message = document.getElementById("portalMessage");
    if(!emailPattern.test(email)){
        message.textContent = "Enter a valid email address before starting a test.";
        document.getElementById("emailInput").focus();
        return;
    }
    var requestedTestId = arguments.length ? String(arguments[0]) : "";
    if(!requestedTestId){message.textContent = "Choose a test from the Tests page.";return;}
    currentEmail = email;
    currentTestId = requestedTestId;
    try{
        const statusResponse = await fetch("/api/public/tests/" + encodeURIComponent(currentTestId) + "/submission-status?email=" + encodeURIComponent(email));
        const status = await statusResponse.json();
        if(status.submitted){
            message.textContent = status.resultsPublished ? "You already submitted this test. Open Results to view the published result." : "Your response has already been submitted. Results will appear after they are published.";
            await loadPortalData();
            return;
        }
        const testResponse = await fetch("/api/public/tests/" + encodeURIComponent(currentTestId));
        const test = await testResponse.json();
        if(!testResponse.ok) throw new Error(test.error || "This test is not available.");
        currentTestTitle = test.title || "Test";
        questions = test.questions || [];
        sections = test.sections || [];
        examDuration = Number(test.config && test.config.examDuration) || 5400;
        totalSeconds = examDuration;
        proctoringMode = test.config && test.config.proctoringEnabled === false ? "off" : "mandatory";
        submitted = false;
        submissionInFlight = false;
        current = 0;
        updateTimerDisplay();
        let savedProgress = localStorage.getItem(getProgressKey(email, currentTestId));
        if(savedProgress){
            savedProgress = remapSavedProgress(savedProgress, test.legacyQuestionOrder, questions);
            localStorage.setItem(getProgressKey(email, currentTestId), savedProgress);
        }
        document.getElementById("loginPage").style.display = "none";
        setupStudentChat(currentEmail);
        initQuiz();
        if(proctoringMode === "off") showFirstInstructions(savedProgress, function(){});
        else startProctoringSetup(function(){showFirstInstructions(savedProgress, function(){});});
    }catch(error){
        console.error("Could not start test", error);
        message.textContent = error.message || "This test could not be started.";
        document.getElementById("loginPage").style.display = "flex";
    }
}

/* Show the first instructions screen. Used both when proctoring is off and
   after the proctoring setup completes. */
function showFirstInstructions(savedProgress, onDone){
    if(savedProgress){
        const data = JSON.parse(savedProgress);
        userAnswers = data.answers;
        markedForReview = data.review;
        totalSeconds = data.time;
        current = data.current;

        document.getElementById("quizContainer").style.display="flex";

        restoreAnswers();
        gotoQuestion(current);
        for(let i=0; i<questions.length; i++){
            updateNavColor(i);
        }
        updateTimerDisplay();
        startTimer();
        enterFullscreen();

        if(typeof onDone === "function") onDone();
        return;
    }

    /* Keep the general test instructions before starting. Section-specific
       guidance is displayed on every question instead of interrupting the test. */
    buildInstructionsContent();
    document.getElementById("instructionsOverlay").style.display="flex";
    if(typeof onDone === "function") onDone();
}

/* ========================================= */
/* INSTRUCTIONS OVERLAY                      */
/* ========================================= */

function getSectionSubsections(section){
    if(section.subsections && Array.isArray(section.subsections) && section.subsections.length > 0){
        return section.subsections;
    }
    const defaultLabels = {single:"Single Correct (SCQ)", multi:"Multiple Correct Questions", numerical:"Numerical", integer:"Integer"};
    const defaultTypes = {single:"single", multi:"multi", numerical:"numerical", integer:"integer"};
    const order = section.subsectionOrder || ["single","multi","numerical"];
    return order.map(id => ({
        id: id,
        label: defaultLabels[id] || id,
        type: defaultTypes[id] || id
    }));
}

function getQuestionTotalMarks(q){
    return (q.totalMarks != null ? Number(q.totalMarks) : 4);
}

function getQuestionNegativeMarks(q){
    return (q.negativeMarks != null ? Number(q.negativeMarks) : 1);
}

function getMarkingSchemeRows(qData, secData){
    var typeLabels = {single: "SCQ", multi: "MCQ", numerical: "Numerical", integer: "Integer"};
    var sectionNames = new Map((secData || []).map(function(section){return [String(section.id), section.name || "Section"]; }));
    var schemes = new Map();
    (qData || []).forEach(function(question){
        var type = question.type;
        if(!typeLabels[type]) return;
        var sectionId = String(question.sectionId == null ? "unassigned" : question.sectionId);
        var total = getQuestionTotalMarks(question);
        var negative = getQuestionNegativeMarks(question);
        var key = [sectionId, type, total, negative].join("|");
        if(!schemes.has(key)) schemes.set(key, {
            sectionId: sectionId,
            sectionName: sectionNames.get(sectionId) || (sectionId === "unassigned" ? "Unassigned" : "Section " + sectionId),
            type: type,
            total: total,
            negative: negative
        });
    });
    var rows = Array.from(schemes.values());
    var variantCounts = new Map();
    rows.forEach(function(row){
        var key = row.sectionId + "|" + row.type;
        variantCounts.set(key, (variantCounts.get(key) || 0) + 1);
    });
    var variantNumbers = new Map();
    rows.forEach(function(row){
        var key = row.sectionId + "|" + row.type;
        var variant = (variantNumbers.get(key) || 0) + 1;
        variantNumbers.set(key, variant);
        row.label = row.sectionName + " · " + typeLabels[row.type] +
            (variantCounts.get(key) > 1 ? " (scheme " + variant + ")" : "");
    });
    return rows;
}

function formatMarkingValue(value){
    var numeric = Number(value);
    if(!Number.isFinite(numeric)) return "0";
    return Number.isInteger(numeric) ? String(numeric) : String(Math.round(numeric * 100) / 100);
}

function generateInstructionsHtml(qData, secData, showNavigation){
    if (!qData || !Array.isArray(qData) || qData.length === 0) return '';
    if (!secData || !Array.isArray(secData)) secData = [];

    let html = "";

    /* SECTIONS */
    html += '<div class="instruction-card">';
    html += '<h2>\uD83D\uDCC2 Sections</h2>';
    html += '<p>The test has the following sections:</p>';
    html += '<ul class="instruction-list">';
    secData.forEach(section => {
        var subs = getSectionSubsections(section);
        var count = qData.filter(function(q){ return q.sectionId === section.id; }).length;
        var subLabels = subs.map(function(sub){ return sub.label; }).join(", ");
        html += '<li><strong>' + escHtml(section.name) + '</strong> \u2014 ' + count + ' question' + (count !== 1 ? 's' : '') + '<br><span class="instruction-sub">Types: ' + subLabels + '</span></li>';
    });
    html += '</ul></div>';

    /* QUESTION TYPES */
    var seenTypes = {};
    var typeCards = "";
    secData.forEach(section => {
        var subs = getSectionSubsections(section);
        subs.forEach(sub => {
            var typeInfo = getTypeInfo(sub.type, sub.label);
            if(typeInfo){
                var description = String(sub.typeInstruction || typeInfo.description).trim();
                var seenKey = String(sub.type) + "|" + description;
                if(seenTypes[seenKey]) return;
                seenTypes[seenKey] = true;
                typeCards += '<li><span class="type-badge ' + typeInfo.badgeClass + '">' + typeInfo.shortLabel + '</span><strong>' + escHtml(sub.label) + '</strong> \u2014 <span class="type-description">' + escHtml(description).replace(/\n/g, "<br>") + '</span></li>';
            }
        });
    });
    html += '<div class="instruction-card">';
    html += '<h2>\uD83D\uDCCB Question Types</h2>';
    html += '<ul class="instruction-list instruction-types">' + typeCards + '</ul></div>';

    /* MARKING SCHEME: show actual section/type values rather than averages. */
    var markingRows = getMarkingSchemeRows(qData, secData);
    html += '<div class="instruction-card">';
    html += '<h2>\uD83D\uDCCA Marking Scheme</h2>';
    html += '<div class="marking-table-wrap"><table class="marking-table"><thead><tr><th>Section / type</th><th>Correct</th><th>Partially correct</th><th>Incorrect</th><th>Not attempted</th></tr></thead><tbody>';
    markingRows.forEach(function(row){
        var wrongMark = Number(row.negative) === 0 ? "0" : "-" + formatMarkingValue(row.negative);
        html += '<tr><td>' + escHtml(row.label) + '</td><td class="marks-positive">+' + formatMarkingValue(row.total) + '</td>' +
            '<td class="marks-partial">' + (row.type === "multi" ? "+1" : "—") + '</td>' +
            '<td class="marks-negative">' + wrongMark + '</td><td class="marks-neutral">0</td></tr>';
    });
    if(!markingRows.length) html += '<tr><td colspan="5">No question marking values are available.</td></tr>';
    html += '</tbody></table></div>';
    html += '</div>';

    /* NAVIGATION GUIDE - only in on-screen overlay, not in QP PDF */
    if (showNavigation !== false) {
    html += '<div class="instruction-card">';
    html += '<h2>\uD83E\uDDED Navigation</h2>';
    html += '<ul class="instruction-list">';
    html += '<li><span class="nav-dot green-dot"></span><strong>Green</strong> \u2014 Answered</li>';
    html += '<li><span class="nav-dot red-dot"></span><strong>Red</strong> \u2014 Visited but not answered</li>';
    html += '<li><span class="nav-dot yellow-dot"></span><strong>Yellow</strong> \u2014 Marked for review</li>';
    html += '<li><span class="nav-dot white-dot"></span><strong>White</strong> \u2014 Not visited</li>';
    html += '</ul></div>';
    }

    return html;
}

function buildInstructionsContent(){
    var html = generateInstructionsHtml(questions, sections);
    var body = document.getElementById("instructionsBody");
    if(window.MathJax && typeof MathJax.typesetClear === "function"){
        MathJax.typesetClear([body]);
    }
    body.innerHTML = html;

    if(window.MathJax && typeof MathJax.typesetPromise === "function"){
        MathJax.typesetPromise([body]).catch(function(){});
    }
}

function getTypeInfo(type, label){
    if(type === "single"){
        return {
            shortLabel: "SCQ",
            badgeClass: "type-scq",
            description: "Exactly one option is correct. Select it."
        };
    }
    if(type === "multi"){
        return {
            shortLabel: "MCQ",
            badgeClass: "type-mcq",
            description: "One or more options may be correct. Select every correct option."
        };
    }
    if(type === "numerical"){
        return {
            shortLabel: "NUM",
            badgeClass: "type-num",
            description: "Enter a numerical answer. Decimals and negative values are allowed."
        };
    }
    if(type === "integer"){
        return {
            shortLabel: "INT",
            badgeClass: "type-int",
            description: "Enter a positive integer only. Use the arrows to change it by 1."
        };
    }
    return null;
}

function continueToTest(){

    enterFullscreen();

    document.getElementById(
        "instructionsOverlay"
    ).style.display="none";

    document.getElementById(
        "quizContainer"
    ).style.display="flex";

    /* Reset button for potential re-show */
    document.getElementById(
        "continueBtn"
    ).textContent = "▶ Continue Test";

    document.getElementById(
        "continueBtn"
    ).onclick = continueToTest;

    updateTimerDisplay();

    startTimer();

    enterFullscreen();
}

function showInstructionsOverlay(){

    if(submitted)
        return;

    buildInstructionsContent();

    /* Switch to resume mode */
    document.getElementById(
        "continueBtn"
    ).textContent = "◀ Resume Test";

    document.getElementById(
        "continueBtn"
    ).onclick = hideInstructionsOverlay;

    document.getElementById(
        "instructionsOverlay"
    ).style.display="flex";
}

function hideInstructionsOverlay(){

    document.getElementById(
        "instructionsOverlay"
    ).style.display="none";

    /* Reset button */
    document.getElementById(
        "continueBtn"
    ).textContent = "▶ Continue Test";

    document.getElementById(
        "continueBtn"
    ).onclick = continueToTest;
}

/* ========================================= */
/* CUSTOM MODAL (does not trigger fullscreen exit) */
/* ========================================= */

function showModal(message, isConfirm = false) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'custom-modal-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.55);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:99999;padding:20px;box-sizing:border-box';
        
        const box = document.createElement('div');
        box.className = 'custom-modal';
        box.style.cssText = 'background:white;border-radius:14px;padding:28px 32px;max-width:420px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,0.25);animation:modalFadeIn 0.25s ease-out;text-align:center';
        
        const msgEl = document.createElement('p');
        msgEl.className = 'custom-modal-message';
        msgEl.style.cssText = 'margin:0 0 22px 0;font-size:16px;color:#333;line-height:1.6;font-family:Arial,sans-serif';
        msgEl.textContent = message;
        
        const btnWrap = document.createElement('div');
        btnWrap.className = 'custom-modal-buttons';
        btnWrap.style.cssText = 'display:flex;gap:10px;justify-content:center';
        
        if(isConfirm) {
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'custom-modal-cancel-btn';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.style.cssText = 'padding:10px 24px;border-radius:8px;border:2px solid #ccc;background:#f5f5f5;color:#555;font-size:14px;font-weight:bold;cursor:pointer;transition:0.15s;font-family:Arial,sans-serif';
            cancelBtn.onmouseover = function(){ this.style.borderColor = '#999'; };
            cancelBtn.onmouseout = function(){ this.style.borderColor = '#ccc'; };
            cancelBtn.onclick = function() {
                document.body.removeChild(overlay);
                resolve(false);
            };
            btnWrap.appendChild(cancelBtn);
        }
        
        const okBtn = document.createElement('button');
        okBtn.className = 'custom-modal-ok-btn';
        okBtn.textContent = isConfirm ? 'Submit' : 'OK';
        okBtn.style.cssText = 'padding:10px 24px;border-radius:8px;border:2px solid transparent;background:#1976d2;color:white;font-size:14px;font-weight:bold;cursor:pointer;transition:0.15s;font-family:Arial,sans-serif';
        okBtn.onmouseover = function(){ this.style.borderColor = 'white'; };
        okBtn.onmouseout = function(){ this.style.borderColor = 'transparent'; };
        okBtn.onclick = function() {
            document.body.removeChild(overlay);
            resolve(true);
        };
        btnWrap.appendChild(okBtn);
        
        box.appendChild(msgEl);
        box.appendChild(btnWrap);
        overlay.appendChild(box);
        
        // Handle dark mode
        if(document.body.classList.contains('darkMode')) {
            box.style.background = '#2a2a2a';
            msgEl.style.color = '#e0e0e0';
            const cancel = box.querySelector('.custom-modal-cancel-btn');
            if(cancel) {
                cancel.style.background = '#3a3a3a';
                cancel.style.color = '#ccc';
                cancel.style.borderColor = '#555';
            }
        }
        
        document.body.appendChild(overlay);
        
        // Focus trap - focus the OK button
        setTimeout(function(){ okBtn.focus(); }, 50);
    });
}

/* full screen */

function enterFullscreen(){

    const elem = document.documentElement;
    const request = elem.requestFullscreen || elem.webkitRequestFullscreen || elem.msRequestFullscreen;

    if(!request || document.fullscreenElement) return;

    try{
        const result = request.call(elem);
        if(result && typeof result.catch === "function") result.catch(function(){});
    } catch(err){}
}

/* The exam always runs fullscreen: any click or key while the test is on screen
   and fullscreen is not active asks the browser to re-enter it. */
function ensureExamFullscreen(){
    if(submitted) return;
    const quiz = document.getElementById("quizContainer");
    if(!quiz || quiz.style.display === "none") return;
    if(document.fullscreenElement) return;
    enterFullscreen();
}

function bindFullscreenNudge(){
    if(bindFullscreenNudge.done) return;
    bindFullscreenNudge.done = true;

    ["click", "keydown", "touchstart"].forEach(function(evt){
        document.addEventListener(evt, ensureExamFullscreen, true);
    });
}

function exitFullscreen(){
    let exit = null;
    if(document.exitFullscreen){
        exit = document.exitFullscreen;
    }
    else if(document.webkitExitFullscreen){
        exit = document.webkitExitFullscreen;
    }
    else if(document.msExitFullscreen){
        exit = document.msExitFullscreen;
    }

    if(!exit) return Promise.resolve();
    try{
        return Promise.resolve(exit.call(document)).catch(function(){});
    } catch(err){
        return Promise.resolve();
    }
}

/* ========================================= */
/* RENDER QUESTIONS */
/* ========================================= */

function renderQuestions(){

    let html = "";

    questions.forEach((q,index)=>{

        const sec = getQuestionSection(index);
        const sub = getQuestionSubsection(index);
        let headerHtml = '';
        if(sec) {
            const questionType = (sub && sub.type) || q.type;
            const typeInfo = getTypeInfo(questionType, sub && sub.label);
            const totalMarks = getQuestionTotalMarks(q);
            const negativeMarks = getQuestionNegativeMarks(q);
            const defaultMarkingText = q.type === "multi"
                ? `+${totalMarks} all correct · +1 if correct options are missed without selecting a wrong option · -${negativeMarks} if any wrong option is selected · 0 unanswered`
                : `+${totalMarks} correct · -${negativeMarks} incorrect · 0 unanswered`;
            const subsectionMarking = String(sub && sub.marking || "").trim();
            const markingText = subsectionMarking || defaultMarkingText;

            headerHtml = `<div class="question-section-header">
                <div class="question-section-title">
                    <span class="q-section-name">${escHtml(sec.name)}</span>`;
            if(sub) {
                headerHtml += ` <span class="q-section-sep">›</span> <span class="q-subsection-name">${escHtml(sub.label)}</span>`;
            }
            headerHtml += `</div>`;
            const subsectionInstruction = String(sub && sub.instruction || "").trim();
            const instructionText = subsectionInstruction || (typeInfo && typeInfo.description) || "";
            if(instructionText) {
                headerHtml += `<div class="question-section-instruction"><strong>Instructions:</strong> ${escHtml(instructionText)}</div>`;
            }
            headerHtml += `<div class="question-section-marking"><strong>Marking:</strong> ${escHtml(markingText)}</div>
            </div>`;
        }

        html += `
        <div
        class="question ${index===0 ? 'active' : ''}"
        id="q${index}">

        <div class="question-content-column">

        ${headerHtml}

        <div class="question-scrollable">

        <h2>Q${index+1}</h2>

        <div class="question-text">

${
renderQuestionContent(
    q.question,
    q.images || [],
    q.tables || [],
    true,
    [q.question].concat(q.options || []).join("\n")
)
}

</div>
        `;

        /* SINGLE */

        if(q.type==="single"){

            q.options.forEach((op,i)=>{

                const renderedOption = renderQuestionContent(op, q.images || [], q.tables || [], false);
                const letter = String.fromCharCode(65 + i);

                html += `
                <div class="option">

                <label>

                <input
                type="radio"
                name="q${index}"
                onchange="saveSingle(${index},${i})">

                <span class="option-letter">${letter}.</span> ${renderedOption}

                </label>

                </div>
                `;
            });
        }

        /* MULTI */

        else if(q.type==="multi"){

            q.options.forEach((op,i)=>{

                const renderedOption = renderQuestionContent(op, q.images || [], q.tables || [], false);
                const letter = String.fromCharCode(65 + i);

                html += `
                <div class="option">

                <label>

                <input
                type="checkbox"
                class="multi${index}"
                value="${i}"
                onchange="saveMulti(${index})">

                <span class="option-letter">${letter}.</span> ${renderedOption}

                </label>

                </div>
                `;
            });
        }

        /* NUMERICAL */

        else if(q.type === "numerical"){

            html += `
            <input
            class="numerical-answer-input"
            type="text"
            inputmode="decimal"
            data-numerical-answer="true"
            autocomplete="off"
            placeholder="Answer"
            value="${escHtml(String(userAnswers[index] ?? ""))}"
            oninput="saveNumerical(${index},this.value)">
            `;
        }
        else if(q.type === "integer"){
            html += `
            <div class="integer-answer-control">
                <input
                class="integer-answer-input"
                type="text"
                inputmode="numeric"
                pattern="[1-9][0-9]*"
                data-integer-answer="true"
                autocomplete="off"
                placeholder="Positive integer"
                aria-label="Positive integer answer"
                value="${escHtml(String(userAnswers[index] ?? ""))}"
                onbeforeinput="guardIntegerInput(event,this)"
                oninput="saveInteger(${index},this)">
                <div class="integer-answer-stepper" role="group" aria-label="Change answer by one">
                    <button type="button" aria-label="Increase answer by 1" title="Increase by 1" onclick="stepIntegerAnswer(${index},1)">▲</button>
                    <button type="button" aria-label="Decrease answer by 1" title="Decrease by 1" onclick="stepIntegerAnswer(${index},-1)">▼</button>
                </div>
            </div>
            `;
        }

        html += `
            </div>

            <div class="question-action-bar">

                <div class="question-action-row">

                    <button
                    class="clearRespBtn"
                    onclick="clearResponse(${index})">

                    Clear Response

                    </button>

                    <button
                    class="reviewBtn"
                    onclick="markReview(${index})">

                    Mark For Review

                    </button>

                    <button
                    class="clearReviewBtn"
                    onclick="clearReview(${index})">

                    Clear Review

                    </button>

                </div>

                <div class="question-nav-row">

                    <button
                    class="prevBtn"
                    onclick="prevQuestion()">

                    Previous

                    </button>

                    <button
                    class="nextBtn"
                    onclick="nextQuestion()">

                    Save & Next

                    </button>

                </div>

            </div>

        </div>`;
    });

    const questionsContainer = document.getElementById("questions");
    questionsContainer.innerHTML = html;
    questions.forEach((_, index) => {
        const questionElement = document.getElementById(`q${index}`);
        if(questionElement && questionElement.parentElement !== questionsContainer){
            questionsContainer.appendChild(questionElement);
        }
    });
    typesetQuestion(0);
}

function typesetQuestion(index){
    const question = document.getElementById("q" + index);
    if(!question || !window.MathJax || typeof window.MathJax.typesetPromise !== "function") return;
    if(!/\\\(/.test(question.textContent || "")) return;
    return window.MathJax.typesetPromise([question]).catch(function(){});
}

/* ========================================= */
/* NAVIGATION */
/* ========================================= */

function renderNav(){

    let html = "";
    let globalIdx = 0;

    sections.forEach(section => {

        const subs = getSectionSubsections(section);
        const sectionQuestions = questions.filter(q => q.sectionId === section.id);
        if(sectionQuestions.length === 0) return;

        html += `<div class="sectionLabel clickable-section" onclick="onSectionClick(${section.id})" title="Jump to the first question in ${escHtml(section.name)}">
            <span class="section-arrow">▶</span>
            ${escHtml(section.name)}
        </div>`;

        subs.forEach(sub => {

            const subQs = sectionQuestions.filter(q => (q.subsection || q.type) === sub.id);
            if(subQs.length === 0) return;

            const firstQIdx = questions.indexOf(subQs[0]);
            html += `<div class="subsectionLabel clickable-subsection" onclick="onSubsectionClick(${section.id},'${sub.id}')" title="Jump to the first ${escHtml(sub.label)} question">
                <span class="subsection-arrow">▸</span>
                ${escHtml(sub.label)}
            </div>`;
            html += `<div class="sectionNavGrid">`;

            subQs.forEach(q => {
                const idx = questions.indexOf(q);
                const isFirst = idx === firstQIdx;
                html += `
                <button
                class="navbtn${isFirst ? ' first-in-subsection' : ''}"
                id="nav${idx}"
                onclick="gotoQuestion(${idx})" 
                title="Go to question ${globalIdx+1}">

                ${globalIdx+1}

                </button>
                `;
                globalIdx++;
            });

            html += `</div>`;
        });
    });

    document.getElementById("allNav").innerHTML = html;
}

function updateProgressBar(){

    let attempted = 0;

    userAnswers.forEach(ans=>{

        if(
            ans!==null &&
            ans!=="" &&
            !(Array.isArray(ans) &&
            ans.length===0)
        ){

            attempted++;
        }
    });

    const percent =

    (attempted/questions.length)*100;

    document.getElementById(
        "progressBar"
    ).style.width =

    percent + "%";

    document.getElementById(
        "progressText"
    ).innerHTML =

    `${attempted} / ${questions.length} Attempted`;
}

function updateNavColor(index){

    const btn =

    document.getElementById(
        "nav"+index
    );

    /* RESET */

    btn.className = "navbtn";

    /* REVIEW */

    if(markedForReview[index]){

        btn.classList.add(
            "yellow"
        );

        return;
    }

    const ans =
    userAnswers[index];

    const attempted =

    ans!==null &&
    ans!=="" &&
    !(Array.isArray(ans) &&
    ans.length===0);

    /* ATTEMPTED */

    if(attempted){

        btn.classList.add(
            "green"
        );
    }

    /* VISITED BUT NOT ANSWERED */

    else if(visited[index]){

        btn.classList.add(
            "red"
        );
    }

    /* NEVER VISITED - no extra color class */
}

function gotoQuestion(index){
    if(submitted) return;
    if(!Number.isInteger(index) || index < 0 || index >= questions.length) return;

    const questionsContainer = document.getElementById("questions");
    const nextQuestion = document.getElementById(`q${index}`);
    if(!questionsContainer || !nextQuestion || !questionsContainer.contains(nextQuestion)) return;

    visited[index]=true;

    questionsContainer.querySelectorAll(".question.active").forEach(question => {
        question.classList.remove("active");
        question.setAttribute("aria-hidden", "true");
    });

    // Keep the selected question as a direct flex child if imported content
    // caused later questions to be nested inside an earlier question.
    if(nextQuestion.parentElement !== questionsContainer){
        questionsContainer.appendChild(nextQuestion);
    }
    nextQuestion.classList.add("active");
    nextQuestion.setAttribute("aria-hidden", "false");

    current=index;
    updateNavColor(index);

    const questionScroll = nextQuestion.querySelector(".question-scrollable");
    const resetQuestionScroll = function(){
        if(!questionScroll) return;
        questionScroll.scrollTop = 0;
        questionScroll.scrollLeft = 0;
    };
    resetQuestionScroll();
    requestAnimationFrame(resetQuestionScroll);

    const typesetPromise = typesetQuestion(index);
    if(typesetPromise && typeof typesetPromise.then === "function"){
        typesetPromise.then(function(){ requestAnimationFrame(resetQuestionScroll); });
    }
}

function    gotoSection(sectionName){

    if(submitted)
        return;

    for(let i=0;i<questions.length;i++){

        const sec = sections.find(s => s.name === sectionName);
        if(sec && questions[i].sectionId === sec.id){
            gotoQuestion(i);
            break;
        }
    }
}

function onSectionClick(sectionId){
    if(submitted) return;
    const firstQuestionIndex = questions.findIndex(q => q.sectionId === sectionId);
    if(firstQuestionIndex >= 0) gotoQuestion(firstQuestionIndex);
}

function onSubsectionClick(sectionId, subId){
    if(submitted) return;
    const firstQuestionIndex = questions.findIndex(q => q.sectionId === sectionId && (q.subsection || q.type) === subId);
    if(firstQuestionIndex >= 0) gotoQuestion(firstQuestionIndex);
}

async function nextQuestion(){

    if(submitted)
        return;

    if(current<questions.length-1){

        gotoQuestion(current+1);
    } else if(current === questions.length - 1) {
        await showModal("This is the last question of test");
    }
}

function prevQuestion(){

    if(submitted)
        return;

    if(current>0){

        gotoQuestion(current-1);
    }
}

/* ========================================= */
/* SAVE ANSWERS */
/* ========================================= */

function saveSingle(index,val){

    if(submitted)
        return;

    userAnswers[index]=val;

    updateNavColor(index);

    updateProgressBar();
}

function saveMulti(index){

    if(submitted)
        return;

    let arr=[];

    document.querySelectorAll(`.multi${index}`)
    .forEach((x,i)=>{

        if(x.checked)
            arr.push(i);
    });

    userAnswers[index]=arr;

    updateNavColor(index);

    updateProgressBar();
    
}

function saveNumerical(index,val){

    if(submitted)
        return;

    userAnswers[index]=String(val).trim();

    updateNavColor(index);

    updateProgressBar();
}

function guardIntegerInput(event,input){
    if(event.inputType && event.inputType.indexOf("insert") !== 0) return;
    var inserted = event.data;
    if(inserted == null && event.dataTransfer && typeof event.dataTransfer.getData === "function"){
        inserted = event.dataTransfer.getData("text/plain");
    }
    if(inserted == null) return;
    var start = input.selectionStart == null ? input.value.length : input.selectionStart;
    var end = input.selectionEnd == null ? start : input.selectionEnd;
    var candidate = input.value.slice(0, start) + inserted + input.value.slice(end);
    if(candidate !== "" && !/^[1-9]\d*$/.test(candidate)) event.preventDefault();
}

function saveInteger(index,input){
    if(submitted) return;
    var value = String(input.value || "");
    if(value !== "" && !/^[1-9]\d*$/.test(value)){
        input.value = userAnswers[index] == null ? "" : String(userAnswers[index]);
        return;
    }
    saveNumerical(index,value);
}

function stepIntegerAnswer(index,change){
    if(submitted) return;
    var input = document.querySelector(`#q${index} input[data-integer-answer="true"]`);
    if(!input) return;
    var current = String(input.value || "");
    var next = current === "" ? (change > 0 ? 1 : "") : String(Math.max(1, Number(current) + change));
    input.value = String(next);
    saveInteger(index,input);
}

if(document.body.dataset.page !== "results"){
document.addEventListener(

    "contextmenu",

    e => e.preventDefault()
);

document.addEventListener(

    "keydown",

    function(e){

        if(

            (e.ctrlKey &&
            (e.key==="c" ||
             e.key==="u" ||
             e.key==="s"))

            ||

            e.key==="F12"
        ){

            e.preventDefault();
        }
    }
);

document.addEventListener(

    "selectstart",

    function(e){

        if(

            e.target.tagName !== "INPUT" &&

            e.target.tagName !== "TEXTAREA"
        ){

            e.preventDefault();
        }
    }
);
}



/* ========================================= */
/* CLEAR */
/* ========================================= */

function clearSingle(index){

    if(submitted)
        return;

    document
    .querySelectorAll(`input[name="q${index}"]`)
    .forEach(x=>x.checked=false);

    userAnswers[index]=null;

    updateNavColor(index);
    updateProgressBar();
}

function clearMulti(index){

    if(submitted)
        return;

    document
    .querySelectorAll(`.multi${index}`)
    .forEach(x=>x.checked=false);

    userAnswers[index]=[];

    updateNavColor(index);
    updateProgressBar();
}

function markReview(index){

    markedForReview[index]=true;

    updateNavColor(index);
}

function clearReview(index){

    markedForReview[index]=false;

    updateNavColor(index);
}

function clearResponse(index){

    if(submitted)
        return;

    const q = questions[index];

    if(!q) return;

    if(q.type==="single"){

        clearSingle(index);
    }

    else if(q.type==="multi"){

        clearMulti(index);
    }

    else if(q.type==="numerical" || q.type==="integer"){

        const input = document.querySelector(`#q${index} input[data-numerical-answer="true"], #q${index} input[data-integer-answer="true"]`);

        if(input) input.value="";

        userAnswers[index]=null;

        updateNavColor(index);

        updateProgressBar();
    }
}

/* ========================================= */
/* HELPERS */
/* ========================================= */

function arraysEqual(a,b){

    if(a.length!==b.length)
        return false;

    a=[...a].sort();

    b=[...b].sort();

    for(let i=0;i<a.length;i++)
        if(a[i]!==b[i])
            return false;

    return true;
}

/* ========================================= */
/* GRADING */
/* ========================================= */

function gradeQuestion(q, user){

    if(
        user===null ||
        user==="" ||
        (Array.isArray(user) && user.length===0)
    )
        return 0;

    const totalMarks = getQuestionTotalMarks(q);
    const negativeMarks = getQuestionNegativeMarks(q);

    /* SINGLE */

    if(q.type==="single"){

        return user===q.answer ? totalMarks : -negativeMarks;
    }

    /* MULTI */

    if(q.type==="multi"){

        for(let x of user){

            if(!q.answer.includes(x))
                return -negativeMarks;
        }

        if(arraysEqual(user,q.answer))
            return totalMarks;

        /* Some correct options missing (and none wrong) -> fixed 1 mark */

        return 1;
    }

    /* NUMERICAL */

    if(q.type==="numerical" || q.type==="integer"){

        if(q.type === "integer" && !/^[1-9]\d*$/.test(String(user))) return -negativeMarks;
        const isCorrect = typeof q.answer === "string"
            ? String(user).trim() === q.answer.trim()
            : Number(user) === Number(q.answer);
        return isCorrect
        ? totalMarks
        : -negativeMarks;
    }

    return 0;
}

/* ========================================= */
/* SUBMIT */
/* ========================================= */

function finishTestSubmission(){
    if(submitted) return;
    submitted = true;
    clearInterval(timerInterval);
    timerInterval = null;
    stopProctoring(true);
    stopStudentChat();
    localStorage.removeItem(getProgressKey());
    try{
        var fullscreenExit = exitFullscreen();
        if(fullscreenExit && typeof fullscreenExit.catch === "function") fullscreenExit.catch(function(){});
    }catch(error){}
    document.getElementById("quizContainer").style.display = "none";
    document.getElementById("instructionsOverlay").style.display = "none";
    document.getElementById("proctorOverlay").style.display = "none";
    document.getElementById("loginPage").style.display = "flex";
    document.getElementById("emailInput").value = "";
    pendingTestId = "";
    var portalMessage = document.getElementById("portalMessage");
    portalMessage.textContent = "✓ Test submitted successfully. Your response for “" + currentTestTitle + "” has been recorded. Your result will appear in Results after it is checked and published.";
    portalMessage.classList.add("submission-success-message");
    loadPortalData();
}

async function submissionWasSaved(){
    var controller = new AbortController();
    var timeout = setTimeout(function(){controller.abort();}, 5000);
    try{
        var response = await fetch("/api/public/tests/" + encodeURIComponent(currentTestId) + "/submission-status?email=" + encodeURIComponent(currentEmail), {signal:controller.signal});
        if(!response.ok) return false;
        var status = await response.json();
        return !!status.submitted;
    }catch(error){
        return false;
    }finally{
        clearTimeout(timeout);
    }
}

async function submitTest(autoSubmitted = false){
    if(submitted || submissionInFlight) return;
    if(!autoSubmitted){
        var confirmed = await showModal("Submit your responses now? You will not see the score until the results are published.", true);
        if(!confirmed) return;
    }
    submissionInFlight = true;
    var submitButton = document.getElementById("examSubmitBtn");
    if(submitButton){submitButton.disabled = true;submitButton.textContent = "Submitting…";}
    var requestController = new AbortController();
    var requestTimeout = setTimeout(function(){requestController.abort();}, 30000);
    try{
        var response = await fetch("/api/public/tests/" + encodeURIComponent(currentTestId) + "/submissions", {
            method: "POST",
            headers: {"Content-Type":"application/json"},
            body: JSON.stringify({email:currentEmail, answers:userAnswers, timeTakenSeconds:Math.max(0, examDuration - totalSeconds)}),
            signal: requestController.signal
        });
        var data = await response.json();
        if(!response.ok){
            if(response.status === 409 && await submissionWasSaved()){
                finishTestSubmission();
                return;
            }
            throw new Error(data.error || "Submission failed");
        }
        finishTestSubmission();
    }catch(error){
        console.error("Submission error", error);
        if(error && error.name === "AbortError" && await submissionWasSaved()){
            finishTestSubmission();
            return;
        }
        if(submitButton){submitButton.disabled = false;submitButton.textContent = "Submit Test";}
        await showModal(error && error.name === "AbortError"
            ? "Submission is taking too long and has not been confirmed. Check your connection, then try again."
            : (error.message || "Your response could not be submitted. Please try again."));
    }finally{
        clearTimeout(requestTimeout);
        submissionInFlight = false;
    }
}
/* ========================================= */
/* SHOW OLD RESULT */
/* ========================================= */

/* ========================================= */
/* RESULT PAGE */
/* ========================================= */

let resultMathJaxReadyPromise = null;
let resultMathJaxQueue = Promise.resolve();
let resultMathObserver = null;
let resultMathScrollHandler = null;

function ensureResultMathJax(){
    if(window.MathJax && typeof window.MathJax.typesetPromise === "function"){
        const startup = window.MathJax.startup && window.MathJax.startup.promise;
        return Promise.resolve(startup).then(function(){ return window.MathJax; });
    }
    if(resultMathJaxReadyPromise) return resultMathJaxReadyPromise;

    let script = document.querySelector('script[src*="mathjax@3"]');
    if(!script){
        script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js";
        script.async = true;
        document.head.appendChild(script);
    }

    resultMathJaxReadyPromise = new Promise(function(resolve){
        let timeout = setTimeout(function(){ resolve(null); }, 15000);
        function finish(){
            clearTimeout(timeout);
            const mathJax = window.MathJax;
            const startup = mathJax && mathJax.startup && mathJax.startup.promise;
            Promise.resolve(startup).then(function(){
                resolve(mathJax && typeof mathJax.typesetPromise === "function" ? mathJax : null);
            }).catch(function(){ resolve(null); });
        }
        script.addEventListener("load", finish, {once: true});
        script.addEventListener("error", function(){
            clearTimeout(timeout);
            resolve(null);
        }, {once: true});
    });
    return resultMathJaxReadyPromise;
}

function typesetResultReview(review){
    if(!review) return Promise.resolve(false);
    if(review.dataset.mathTypeset === "done") return Promise.resolve(true);
    if(review._mathTypesetPromise) return review._mathTypesetPromise;
    if(!/\\\(/.test(review.textContent || "")){
        review.dataset.mathTypeset = "done";
        return Promise.resolve(true);
    }

    review.dataset.mathTypeset = "pending";
    const work = resultMathJaxQueue.then(function(){
        return ensureResultMathJax();
    }).then(function(mathJax){
        if(!mathJax || typeof mathJax.typesetPromise !== "function") return false;
        return mathJax.typesetPromise([review]).then(function(){ return true; }, function(){ return false; });
    }).catch(function(){ return false; });

    resultMathJaxQueue = work.then(function(){}, function(){});
    review._mathTypesetPromise = work.then(function(success){
        if(success) review.dataset.mathTypeset = "done";
        else delete review.dataset.mathTypeset;
        return success;
    }).finally(function(){
        delete review._mathTypesetPromise;
    });
    return review._mathTypesetPromise;
}

function clearResultMathObserver(){
    if(resultMathObserver){
        resultMathObserver.disconnect();
        resultMathObserver = null;
    }
    if(resultMathScrollHandler){
        window.removeEventListener("scroll", resultMathScrollHandler);
        window.removeEventListener("resize", resultMathScrollHandler);
        resultMathScrollHandler = null;
    }
}

function setupLazyResultMathTypesetting(){
    clearResultMathObserver();
    const reviews = Array.prototype.slice.call(document.querySelectorAll("#reviewArea .review"));
    if(reviews.length === 0) return;

    if("IntersectionObserver" in window){
        resultMathObserver = new IntersectionObserver(function(entries){
            entries.forEach(function(entry){
                if(entry.isIntersecting){
                    resultMathObserver.unobserve(entry.target);
                    restoreResultReviewImages(entry.target);
                    typesetResultReview(entry.target);
                }
            });
        }, {rootMargin: "450px 0px"});
        reviews.forEach(function(review){ resultMathObserver.observe(review); });
        return;
    }

    let scanPending = false;
    resultMathScrollHandler = function(){
        if(scanPending) return;
        scanPending = true;
        window.requestAnimationFrame(function(){
            scanPending = false;
            const viewBottom = window.innerHeight + 450;
            reviews.forEach(function(review){
                if(review.dataset.mathTypeset === "done") return;
                const rect = review.getBoundingClientRect();
                if(rect.top < viewBottom && rect.bottom > -450){
                    restoreResultReviewImages(review);
                    typesetResultReview(review);
                }
            });
        });
    };
    window.addEventListener("scroll", resultMathScrollHandler, {passive: true});
    window.addEventListener("resize", resultMathScrollHandler, {passive: true});
    resultMathScrollHandler();
}

async function typesetAllResultReviews(){
    clearResultMathObserver();
    const reviews = Array.prototype.slice.call(document.querySelectorAll("#reviewArea .review"));
    for(let i = 0; i < reviews.length; i++){
        restoreResultReviewImages(reviews[i]);
        await typesetResultReview(reviews[i]);
        if(i % 2 === 1) await new Promise(function(resolve){ setTimeout(resolve, 0); });
    }
}

function openResultPage(
    title,email,totalQ,attempted,
    score,maxMarks,percentage,timeTaken,reviewHTML,
    breakdownHTML,questionsData,
    sectionsData,testId
){

    if(!breakdownHTML) breakdownHTML = "";
    if(!questionsData) questionsData = [];
    if(!sectionsData) sectionsData = [];
    reviewHTML = compactReviewHtmlForStorage(reviewHTML, questionsData);
    window.__resultImageSources = /data-cbt-image="\d+"/.test(reviewHTML)
        ? getInlineResultImageLookup(questionsData).byIndex
        : [];

    const isDark = localStorage.getItem("theme") === "dark";

    const themeIcon = isDark ? "☀️" : "🌙";

    /* BUILD RESULT PAGE INLINE — no document.write, no Blob URL, no embedded <script> tags */
    
    try {
      document.title = title;

      // --- CSS ---
      var oldStyle = document.getElementById('resultInlineStyle');
      if (oldStyle) oldStyle.remove();

      var resultCSS = (
        '*{box-sizing:border-box;margin:0;padding:0}' +
        'body{font-family:Arial,sans-serif;background:#f0f2f5;padding:20px;transition:background 0.3s,color 0.3s}' +
        '.resultDark body,.resultDark{background:#121212 !important;color:#e0e0e0 !important}' +
        '#resultHeader{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px}' +
        '#resultHeaderLeft{display:flex;flex-direction:column;gap:6px}' +
        '#resultHeader h1{margin:0;font-size:24px}' +
        '#resultEmailBadge{font-size:14px;color:#555;background:#e8eaf6;padding:6px 14px;border-radius:20px;display:inline-block}' +
        '.resultDark #resultEmailBadge{color:#ccc;background:#2a2a2a}' +
        '#resultThemeBtn{background:#333;color:white;border:2px solid transparent;border-radius:50%;width:44px;height:44px;font-size:20px;cursor:pointer;transition:0.2s;display:flex;align-items:center;justify-content:center}' +
        '#resultThemeBtn:hover{border-color:white}' +
        '#resultHeaderRight{display:flex;align-items:center;gap:10px}' +
        '.resultDark #resultThemeBtn{background:#555}' +
        '.scoreBox{background:white;padding:24px;border-radius:12px;margin-bottom:24px;box-shadow:0 2px 8px rgba(0,0,0,0.08);transition:background 0.3s}' +
        '.resultDark .scoreBox{background:#1e1e1e !important;box-shadow:0 2px 8px rgba(0,0,0,0.3)}' +
        '.scoreGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:16px;margin-top:16px}' +
        '.scoreItem{text-align:center;padding:14px 10px;border-radius:10px;background:#f8f9fa;transition:background 0.3s}' +
        '.resultDark .scoreItem{background:#2a2a2a !important}' +
        '.scoreItem .label{font-size:13px;color:#666;margin-bottom:4px}' +
        '.resultDark .scoreItem .label{color:#aaa}' +
        '.scoreItem .value{font-size:22px;font-weight:bold;color:#222}' +
        '.resultDark .scoreItem .value{color:#fff}' +
        '.scoreItem .value.greenText{color:#2e7d32}' +
        '.scoreItem .value.orangeText{color:#e65100}' +
        '.scoreItem .value.blueText{color:#1565c0}' +
        '.scoreItem .value.purpleText{color:#6a1b9a}' +
        '.review{border:1px solid #e0e0e0;padding:18px;margin-bottom:18px;border-radius:12px;background:white;line-height:1.8;transition:background 0.3s,border-color 0.3s}' +
        '.resultDark .review{background:#1e1e1e !important;border-color:#333 !important}' +
        '.review p{line-height:1.8}' +
        '.review h3{color:#1565c0;margin-bottom:8px}' +
        '.resultDark .review h3{color:#64b5f6}' +
        '#reviewHeading{font-size:20px;margin-bottom:16px;margin-top:8px}' +
        '.review img{max-width:100%;border-radius:4px;margin:4px 0}' +
        '.review .question-table-wrap{margin:8px 0;overflow-x:auto}' +
        '.review .question-table-wrap table{border-collapse:collapse;width:auto;min-width:200px}' +
        '.review .question-table-wrap td,.review .question-table-wrap th{border:1px solid #bbb;padding:6px 10px;font-size:12px;text-align:center}' +
        '.review .question-table-wrap th{background:#e3f2fd;font-weight:bold}' +
        '.review .review-options{padding-left:8px;margin:8px 0 6px 0}' +
        '.review .review-option{font-size:13px;color:#444;padding:2px 0;line-height:1.6}' +
        '.review .review-option.correctOption{color:#2e7d32;font-weight:bold}' +
        '.correct-badge{display:inline-block;background:#2e7d32;color:#fff;font-size:10px;font-weight:bold;padding:1px 8px;border-radius:10px;margin-left:6px;vertical-align:middle}' +
        '.review-section-info{font-size:13px;color:#1565c0;font-weight:bold;margin:2px 0 1px 0;padding:0;line-height:1.5}' +
        '.review-subsection-info{font-size:12.5px;color:#555;margin:0 0 4px 0;padding:0;line-height:1.5}' +
        '.resultDark .review-section-info{color:#64b5f6}' +
        '.resultDark .review-subsection-info{color:#aaa}' +
        '.resultDark .review .review-option{color:#ccc !important}' +
        '.resultDark .review .review-option.correctOption{color:#66bb6a !important}' +
        '.resultDark .review-question-text{color:#e0e0e0 !important}' +
        '.resultDark .review-details{color:#ccc !important}' +
        '.resultDark .review-details b{color:#ddd !important}' +
        '.question img.question-image{max-width:100%;border-radius:6px;margin:6px 0;display:inline-block;vertical-align:middle}' +
        '.question .question-table-wrap table{border-collapse:collapse;width:auto;min-width:200px;margin:10px 0}' +
        '.question .question-table-wrap td,.question .question-table-wrap th{border:1px solid #bbb;padding:8px 12px;text-align:center;font-size:13px}' +
        '.question .question-table-wrap th{background:#e3f2fd;font-weight:bold}' +
        '.question .question-table-wrap caption{font-size:12px;color:#666;font-style:italic;margin-bottom:4px}' +
        '.question .question-text{line-height:1.8}' +
        '.resultDark .question-table-wrap td,.resultDark .question-table-wrap th{border-color:#555}' +
        '.resultDark .question-table-wrap th{background:#1a237e !important;color:#e0e0e0}' +
        '.resultDark .question-table-wrap td{background:#1e1e1e;color:#e0e0e0}' +
        '.resultDark .review .question-table-wrap td,.resultDark .review .question-table-wrap th{border-color:#555}' +
        '.resultDark .review .question-table-wrap th{background:#1a237e;color:#e0e0e0}' +
        '.sec-breakdown{border:1px solid #e0e0e0;border-radius:10px;padding:14px 18px;margin-bottom:12px;background:#fafafa;transition:background 0.3s,border-color 0.3s}' +
        '.resultDark .sec-breakdown{background:#252525 !important;border-color:#444 !important}' +
        '.sec-breakdown-header{display:flex;justify-content:space-between;align-items:center;font-weight:bold;font-size:15px;margin-bottom:8px}' +
        '.sec-name{color:#1976d2}' +
        '.resultDark .sec-name{color:#64b5f6}' +
        '.sec-score{color:#333}' +
        '.resultDark .sec-score{color:#ccc}' +
        '.subsec-breakdown{display:flex;justify-content:space-between;align-items:center;padding:6px 12px;margin:4px 0 4px 20px;background:white;border-radius:6px;font-size:13px;border:1px solid #eee;transition:background 0.3s,border-color 0.3s}' +
        '.resultDark .subsec-breakdown{background:#1e1e1e !important;border-color:#3a3a3a !important}' +
        '.subsec-name{color:#555;font-weight:normal}' +
        '.resultDark .subsec-name{color:#bbb}' +
        '.subsec-score{font-weight:bold;color:#2e7d32}' +
        '.resultDark .subsec-score{color:#66bb6a}' +
        '@media print{' +
          'body{background:white !important;padding:15px !important;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
          '.resultDark body,.resultDark{background:white !important;color:#222 !important}' +
          '#resultHeaderRight{display:none !important}' +
          '#reviewHeading{margin-top:0;margin-bottom:10px;page-break-before:always}' +
          '.scoreBox{box-shadow:none !important;break-inside:avoid;background:#f8f9fa !important;border:1px solid #ddd}' +
          '.resultDark .scoreBox{background:#f8f9fa !important;border-color:#ddd !important}' +
          '.resultDark .scoreItem{background:#f0f0f0 !important}' +
          '.scoreItem .label{color:#555 !important}' +
          '.scoreItem .value{color:#222 !important}' +
          '.resultDark .review{background:white !important;border-color:#ddd !important}' +
          '.resultDark .review h3{color:#1565c0 !important}' +
          '.review{break-inside:avoid;border:1px solid #ddd;box-shadow:none !important;padding:12px 14px}' +
          '.review .review-option.correctOption{color:#2e7d32 !important}' +
          '.resultDark .review .review-option.correctOption{color:#2e7d32 !important}' +
          '.resultDark .review-options .review-option{color:#444 !important}' +
          '.resultDark .question-table-wrap td,.resultDark .question-table-wrap th{border-color:#bbb !important;background:white !important;color:#222 !important}' +
          '.resultDark .question-table-wrap th{background:#e3f2fd !important;color:#222 !important}' +
          '.sec-breakdown{break-inside:avoid;border:1px solid #ddd;background:#fafafa !important}' +
          '.resultDark .sec-breakdown{background:#fafafa !important;border-color:#ddd !important}' +
          '.resultDark .subsec-breakdown{background:white !important;border-color:#eee !important}' +
          '.resultDark .subsec-name{color:#555 !important}' +
          '.resultDark .sec-name{color:#1976d2 !important}' +
          '.resultDark .sec-score{color:#333 !important}' +
          '.resultDark .subsec-score{color:#2e7d32 !important}' +
          '.review-section-info{color:#1565c0 !important}' +
          '.review-subsection-info{color:#555 !important}' +
          '.resultDark .review-section-info{color:#1565c0 !important}' +
          '.resultDark .review-subsection-info{color:#555 !important}' +
          '#resultEmailBadge{border:1px solid #ccc;color:#555 !important;background:#e8eaf6 !important}' +
          '.resultDark #resultEmailBadge{color:#555 !important;background:#e8eaf6 !important}' +
          'h2#reviewHeading{color:#222 !important}' +
          '.resultDark h2#reviewHeading{color:#222 !important}' +
          '#resultHeaderLeft h1{color:#222 !important}' +
          '.resultDark #resultHeaderLeft h1{color:#222 !important}' +
          '.scoreItem .value.greenText{color:#2e7d32 !important}' +
          '.scoreItem .value.blueText{color:#1565c0 !important}' +
          '.scoreItem .value.orangeText{color:#e65100 !important}' +
          '.scoreItem .value.purpleText{color:#6a1b9a !important}' +
          'img{max-width:100% !important}' +
          '.review img{border:1px solid #eee}' +
          '.review-question-text{line-height:1.7;color:#222 !important}' +
          '.resultDark .review-question-text{color:#222 !important}' +
          '.resultDark .review-details{color:#333 !important}' +
          '.resultDark .review-details b{color:#222 !important}' +
          '.review-options{border-left:3px solid #1976d2;padding:6px 8px 6px 14px;margin:6px 0 8px 0;background:#f8f9fa !important}' +
          '.resultDark .review-options{background:#f0f0f0 !important}' +
          '.review-option{font-size:12.5px !important;padding:4px 0 !important;letter-spacing:0.2px;line-height:1.6 !important;color:#333 !important}' +
          '.review-option.correctOption{color:#2e7d32 !important;font-weight:bold !important}' +
          '.review-option::before{content:\"\";margin-right:0}' +
          '.review-details{display:block !important}' +
          '.review > p{display:block !important}' +
          '.correct-badge{display:inline-block;background:#2e7d32;color:#fff !important;font-size:10px;font-weight:bold;padding:1px 8px;border-radius:10px;margin-left:6px;vertical-align:middle}' +
          '#breakdownArea,.sec-breakdown{margin-bottom:8px}' +
          '@page{margin:15mm 12mm}' +
        '}'
      );

      var styleEl = document.createElement('style');
      styleEl.id = 'resultInlineStyle';
      styleEl.textContent = resultCSS;
      document.head.appendChild(styleEl);

      // --- MathJax config ---
      window.MathJax = window.MathJax || {};
      window.MathJax.tex = window.MathJax.tex || {};
      window.MathJax.tex.inlineMath = [['\\(','\\)']];

      // --- Theme toggle (global function for onclick attribute) ---
      window.toggleResultTheme = function(){
        var html = document.documentElement;
        html.classList.toggle('resultDark');
        var isDark = html.classList.contains('resultDark');
        localStorage.setItem('theme', isDark ? 'dark' : 'light');
        var btn = document.getElementById('resultThemeBtn');
        if (btn) btn.textContent = isDark ? '\u2600\uFE0F' : '\uD83C\uDF19';
      };

      // --- Set window data ---
      window.__questionsData = questionsData || [];
      window.__sectionsData = sectionsData || [];

      // --- Build body HTML (no <script> tags, purely structural) ---
      var bodyHTML = '';

      // Header
      bodyHTML += '<div id="resultHeader">';
      bodyHTML += '<div id="resultHeaderLeft">';
      bodyHTML += '<h1>' + escHtml(title) + '</h1>';
      bodyHTML += '<div id="resultEmailBadge">' + escHtml(email) + '</div>';
      bodyHTML += '</div>';
      bodyHTML += '<div id="resultHeaderRight">';
      bodyHTML += '<button id="resultBackBtn" style="background:#54657d;color:white;border:0;border-radius:8px;padding:8px 13px;font-size:13px;font-weight:bold;cursor:pointer;white-space:nowrap" title="Back to the student portal">← Results</button>';
      bodyHTML += '<button id="resultThemeBtn" onclick="toggleResultTheme()">' + themeIcon + '</button>';
      bodyHTML += '<button id="qpDownloadBtn" style="background:#1565c0;color:white;border:2px solid transparent;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:bold;cursor:pointer;transition:0.2s;white-space:nowrap" onmouseover="this.style.borderColor=\'white\'" onmouseout="this.style.borderColor=\'transparent\'" title="Download the question paper with its answer key">\uD83D\uDCC4 Download Paper &amp; Answers</button>';
      bodyHTML += '<button id="pdfDownloadBtn" style="background:#2e7d32;color:white;border:2px solid transparent;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:bold;cursor:pointer;transition:0.2s;white-space:nowrap" onmouseover="this.style.borderColor=\'white\'" onmouseout="this.style.borderColor=\'transparent\'" title="View a printer-friendly version of your result">\uD83D\uDCC4 View Result in Printable Format</button>';
      bodyHTML += '</div>';
      bodyHTML += '</div>';

      // Score box
      bodyHTML += '<div class="scoreBox"><div class="scoreGrid">';
      bodyHTML += '<div class="scoreItem"><div class="label">Total Questions</div><div class="value blueText">' + totalQ + '</div></div>';
      bodyHTML += '<div class="scoreItem"><div class="label">Attempted</div><div class="value orangeText">' + attempted + '</div></div>';
      bodyHTML += '<div class="scoreItem"><div class="label">Score</div><div class="value greenText">' + Math.round(score) + '/' + Math.round(maxMarks) + '</div></div>';
      bodyHTML += '<div class="scoreItem"><div class="label">Percentage</div><div class="value purpleText">' + percentage + '%</div></div>';
      bodyHTML += '<div class="scoreItem"><div class="label">Time Taken</div><div class="value blueText">' + timeTaken + '</div></div>';
      bodyHTML += '</div></div>';

      // Breakdown
      if (breakdownHTML) {
        bodyHTML += '<div class="scoreBox"><h2 style="font-size:18px;margin-bottom:12px">\uD83D\uDCCA Section-wise Marks</h2><div id="breakdownArea">' + breakdownHTML + '</div></div>';
      }

      // Review
      bodyHTML += '<h2 id="reviewHeading">Question Review</h2>';
      bodyHTML += '<div id="reviewArea">' + reviewHTML + '</div>';

      // Release MathJax references to the exam before replacing its DOM.
      clearResultMathObserver();
      if (window.MathJax && typeof window.MathJax.typesetClear === 'function') {
        window.MathJax.typesetClear();
      }

      // Render body
      document.body.innerHTML = bodyHTML;
      var resultBackBtn = document.getElementById('resultBackBtn');
      if(resultBackBtn) resultBackBtn.addEventListener('click', function(){location.href = '/results?email=' + encodeURIComponent(email) + (testId ? '&testId=' + encodeURIComponent(testId) : '');});

      // Remove test-page darkMode class so it doesn't interfere with result page's own theme
      document.body.classList.remove('darkMode');

      // Apply dark class if needed
      if (isDark) {
        document.documentElement.classList.add('resultDark');
      } else {
        document.documentElement.classList.remove('resultDark');
      }

      // --- Set up event listeners ---

      // Build review options HTML helper
      window.buildReviewOptionsHtml = function(q){
        var letters = ['A','B','C','D','E','F','G','H'];
        var h = '<div class="review-options">';
        if (q.options && q.options.length > 0) {
          for (var oi = 0; oi < q.options.length; oi++) {
            var op = q.options[oi];
            var renderedOp = (typeof renderQuestionContent === 'function')
              ? renderQuestionContent(op, q.images || [], q.tables || [], false)
              : op;
            var letter = oi < letters.length ? letters[oi] : ('Option ' + (oi+1));
            h += '<div class="review-option">' + letter + '. ' + renderedOp + '</div>';
          }
        }
        h += '</div>';
        return h;
      };

      // EscHtml helper
      window.escHtml = function(str){
        if(!str) return '';
        return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
      };

      // Generate question paper HTML
      window.generateQuestionPaperHtml = function(qData, secData) {
        if (!qData || !Array.isArray(qData) || qData.length === 0) return '<p>No questions available.</p>';

        function getSecName(id) {
          if (!secData || !Array.isArray(secData)) return 'Section ' + id;
          var sec = secData.find(function(s){ return s.id === id; });
          return sec ? sec.name : 'Section ' + id;
        }

        function getTypeLabel(q) {
          var typeMap = {single:'Single Correct', multi:'Multiple Correct', numerical:'Numerical Answer', integer:'Integer'};
          return typeMap[q.type] || q.type || '';
        }

        var letters = ['A','B','C','D','E','F','G','H'];

        var sectionsMap = {};
        for (var qi = 0; qi < qData.length; qi++) {
          var q = qData[qi];
          var sid = q.sectionId || 0;
          if (!sectionsMap[sid]) sectionsMap[sid] = {name: getSecName(sid), questions: []};
          sectionsMap[sid].questions.push(q);
        }

        var sortedSecIds = [];
        if (secData && Array.isArray(secData)) {
          for (var si = 0; si < secData.length; si++) {
            if (sectionsMap[secData[si].id]) sortedSecIds.push(secData[si].id);
          }
          for (var key in sectionsMap) {
            var kid = parseInt(key);
            if (sortedSecIds.indexOf(kid) === -1) sortedSecIds.push(kid);
          }
        } else {
          sortedSecIds = Object.keys(sectionsMap).map(Number);
        }

        var globalQNum = 0;
        var h = '<div class="qp-container">';

        for (var si = 0; si < sortedSecIds.length; si++) {
          var sid = sortedSecIds[si];
          var sec = sectionsMap[sid];
          if (!sec) continue;

          h += '<div class="qp-section">';
          h += '<h2 class="qp-section-title">' + window.escHtml(sec.name) + '</h2>';

          var subMap = {};
          for (var qi = 0; qi < sec.questions.length; qi++) {
            var q = sec.questions[qi];
            var subKey = q.subsection || q.type || 'other';
            if (!subMap[subKey]) subMap[subKey] = [];
            subMap[subKey].push(q);
          }

          var sectionConfig = secData && secData.find(function(item){ return String(item.id) === String(sid); });
          var subKeys = sectionConfig ? getSectionSubsections(sectionConfig).map(function(sub){ return String(sub.id); }).filter(function(key){ return !!subMap[key]; }) : [];
          Object.keys(subMap).forEach(function(key){ if(subKeys.indexOf(key) === -1) subKeys.push(key); });
          for (var ski = 0; ski < subKeys.length; ski++) {
            var subQs = subMap[subKeys[ski]];
            if (subQs.length === 0) continue;

            var typeLabel = getTypeLabel(subQs[0]);
            h += '<div class="qp-subsection">';
            h += '<h3 class="qp-subsection-title">' + window.escHtml(typeLabel) + '</h3>';

            for (var qi = 0; qi < subQs.length; qi++) {
              var q = subQs[qi];
              globalQNum++;

              h += '<div class="qp-question">';
              h += '<div class="qp-q-header"><strong>Q' + globalQNum + '.</strong></div>';
              var qText = (q.question || '');
              if (typeof renderQuestionContent === 'function') {
                qText = renderQuestionContent(
                  q.question || '',
                  q.images || [],
                  q.tables || [],
                  true,
                  [q.question || ''].concat(q.options || []).join('\n')
                );
              }
              h += '<div class="qp-q-text">' + qText + '</div>';

              if (q.options && q.options.length > 0) {
                h += '<div class="qp-options">';
                for (var oi = 0; oi < q.options.length; oi++) {
                  var letter = oi < letters.length ? letters[oi] : ('Option ' + (oi + 1));
                  var isCorrect = q.type === 'multi' ? q.answer.indexOf(oi) !== -1 : q.answer === oi;
                  var correctTag = isCorrect ? ' <span class="qpc-badge">\u2714 Correct</span>' : '';
                  h += '<div class="qp-option' + (isCorrect ? ' qp-option-correct' : '') + '">' + letter + '. ' + (q.options[oi] || '') + correctTag + '</div>';
                }
                h += '</div>';
              }

              if (q.type === 'numerical' || q.type === 'integer') {
                h += '<div class="qp-numerical-answer">Answer: ' + window.escHtml(String(q.answer)) + '</div>';
              }

              h += '</div>';
            }
            h += '</div>';
          }

          h += '</div>';
        }

        h += '</div>';
        return h;
      };

      // QP download button
      var qpBtn = document.getElementById('qpDownloadBtn');
      if (qpBtn) {
        qpBtn.addEventListener('click', function(){
          var btn = this;
          btn.disabled = true;
          btn.textContent = 'Preparing...';

          var qData = window.__questionsData || [];
          var secData = window.__sectionsData || [];
          var qpHTML = window.generateQuestionPaperHtml(qData, secData);

          var qpPage = window.open('', '_blank');
          if (!qpPage) {
            alert('Please allow pop-ups to download the question paper.');
            btn.disabled = false;
            btn.textContent = '\uD83D\uDCC4 Download Paper & Answers';
            return;
          }

          qpPage.document.write('<!DOCTYPE html><html><head><title>Question Paper with Answer Key</title>');
          qpPage.document.write('<style>*{box-sizing:border-box;margin:0;padding:0}');
          qpPage.document.write('body{font-family:Arial,sans-serif;padding:30px 40px;background:white;color:#222;line-height:1.7}');
          qpPage.document.write('h1.qp-main-title{font-size:24px;text-align:center;margin-bottom:6px;color:#222}');
          qpPage.document.write('.qp-subtitle{text-align:center;font-size:14px;color:#666;margin-bottom:24px}');
          qpPage.document.write('.qp-section{margin-bottom:28px}');
          qpPage.document.write('.qp-section + .qp-section{page-break-before:always}');
          qpPage.document.write('.qp-section-title{font-size:18px;color:#1565c0;border-bottom:2px solid #1565c0;padding-bottom:4px;margin-bottom:14px;page-break-after:avoid}');
          qpPage.document.write('.qp-subsection-title{font-size:14px;color:#555;margin:12px 0 8px 0;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;page-break-after:avoid}');
          qpPage.document.write('.qp-subsection{margin-bottom:14px}');
          qpPage.document.write('.qp-question{margin-bottom:18px;padding-left:4px;page-break-inside:avoid}');
          qpPage.document.write('.qp-q-header{font-size:14px;margin-bottom:4px;color:#333}');
          qpPage.document.write('.qp-q-text{font-size:14px;margin-bottom:8px;line-height:1.8}');
          qpPage.document.write('.qp-options{padding-left:20px;margin:4px 0}');
          qpPage.document.write('.qp-option{font-size:13.5px;padding:2px 0;color:#444;line-height:1.6}');
          qpPage.document.write('.qp-option-correct{font-weight:bold!important;color:#188038!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}');
          qpPage.document.write('.qpc-badge{display:inline-block;background:#2e7d32;color:#fff;font-size:10px;font-weight:bold;padding:1px 7px;border-radius:10px;margin-left:6px;vertical-align:middle}');
          qpPage.document.write('.qp-numerical-answer{font-size:13.5px;color:#2e7d32;padding-left:20px;margin-top:4px;font-weight:bold}');
          qpPage.document.write('.qp-container img{max-width:100%;border-radius:4px;margin:4px 0}');
          qpPage.document.write('.qp-container table{border-collapse:collapse;margin:8px 0;width:auto;min-width:200px}');
          qpPage.document.write('.qp-container td,.qp-container th{border:1px solid #bbb;padding:6px 10px;font-size:12px;text-align:center}');
          qpPage.document.write('.qp-container th{background:#e3f2fd;font-weight:bold}');
          qpPage.document.write('.instruction-card{border:1px solid #ddd;border-radius:8px;padding:8px 14px;margin-bottom:8px;background:#fafafa}');
          qpPage.document.write('.instruction-card h2{margin:0 0 5px 0;font-size:14px;color:#333}');
          qpPage.document.write('.instruction-card p{margin:3px 0;font-size:12.5px;color:#555;line-height:1.5}');
          qpPage.document.write('.instruction-list{margin:2px 0 0 0;padding:0;list-style:none}');
          qpPage.document.write('.instruction-list li{padding:4px 0 4px 16px;position:relative;font-size:12.5px;color:#444;line-height:1.5;border-bottom:1px solid #eee}');
          qpPage.document.write('.instruction-list li:last-child{border-bottom:none}');
          qpPage.document.write('.instruction-list li::before{content:\"\";position:absolute;left:2px;top:7px;width:6px;height:6px;border-radius:50%;background:#4a90d9}');
          qpPage.document.write('.instruction-sub{font-size:11px;color:#888;display:block;margin-top:1px}');
          qpPage.document.write('.instruction-types li{padding-left:0}');
          qpPage.document.write('.instruction-types li::before{display:none}');
          qpPage.document.write('.type-badge{display:inline-block;padding:2px 7px;border-radius:4px;font-size:10px;font-weight:bold;margin-right:6px;vertical-align:middle}');
          qpPage.document.write('.type-scq{background:#e3f2fd;color:#1565c0}');
          qpPage.document.write('.type-mcq{background:#fce4ec;color:#c62828}');
          qpPage.document.write('.type-num{background:#e8f5e9;color:#2e7d32}');
          qpPage.document.write('.type-int{background:#fff3e0;color:#e65100}');
          qpPage.document.write('.marking-table-wrap{overflow-x:auto;margin:4px 0}');
          qpPage.document.write('.marking-table{width:100%;border-collapse:collapse;font-size:12.5px}');
          qpPage.document.write('.marking-table th{background:#e3f2fd;padding:5px 10px;text-align:left;font-size:12px;font-weight:bold;color:#333;border:1px solid #d0d0d0}');
          qpPage.document.write('.marking-table td{padding:4px 10px;border:1px solid #d0d0d0;color:#444}');
          qpPage.document.write('.marks-positive{font-weight:bold;color:#2e7d32;text-align:center}');
          qpPage.document.write('.marks-negative{font-weight:bold;color:#d32f2f;text-align:center}');
          qpPage.document.write('.marks-neutral{font-weight:bold;color:#888;text-align:center}');
          qpPage.document.write('.marks-partial{font-weight:bold;color:#e65100;text-align:center;font-size:11px}');
          qpPage.document.write('.instruction-note{font-size:11.5px;color:#888;font-style:italic;margin-top:4px}');
          qpPage.document.write('.nav-dot{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:middle;border:1px solid rgba(0,0,0,0.12)}');
          qpPage.document.write('.green-dot{background:green}');
          qpPage.document.write('.red-dot{background:#ff4d4d}');
          qpPage.document.write('.yellow-dot{background:gold}');
          qpPage.document.write('.white-dot{background:white;border:1px solid #ccc}');
          qpPage.document.write('@media print{body{padding:20px 30px}}');
          qpPage.document.write('@page{margin:15mm 12mm}');
          qpPage.document.write('</style>');
          qpPage.document.write('<script id="MathJax-script" async src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js"><\/script>');
          qpPage.document.write('</head><body>');
          qpPage.document.write('<h1 class="qp-main-title">Question Paper with Answer Key</h1>');
          var instrHtml = (typeof generateInstructionsHtml === 'function') ? generateInstructionsHtml(qData, secData, false) : '';
          if (instrHtml) {
            qpPage.document.write('<div class="qp-instructions" style="page-break-after:always;margin-bottom:12px">');
            qpPage.document.write('<h2 style="font-size:16px;margin-bottom:8px;color:#333">Instructions</h2>');
            qpPage.document.write(instrHtml);
            qpPage.document.write('</div>');
          }
          qpPage.document.write(qpHTML);
          qpPage.document.write('<\/body><\/html>');
          qpPage.document.close();

          var mathJaxWaits = 0;
          function finishQuestionPaper(){
            if(qpPage.closed){
              btn.disabled = false;
              btn.textContent = '\uD83D\uDCC4 Download Paper & Answers';
              return;
            }

            var mathJax = qpPage.MathJax;
            if(!mathJax || typeof mathJax.typesetPromise !== 'function'){
              if(mathJaxWaits++ < 100){
                setTimeout(finishQuestionPaper, 100);
                return;
              }
              qpPage.print();
              btn.disabled = false;
              btn.textContent = '\uD83D\uDCC4 Download Paper & Answers';
              return;
            }

            var blocks = Array.prototype.slice.call(qpPage.document.querySelectorAll('.qp-instructions,.qp-question'));
            var renderQueue = Promise.resolve();
            blocks.forEach(function(block){
              renderQueue = renderQueue.then(function(){
                return mathJax.typesetPromise([block]);
              }).then(function(){
                return new Promise(function(resolve){ setTimeout(resolve, 0); });
              });
            });
            renderQueue.then(function(){ qpPage.print(); }).catch(function(){ qpPage.print(); }).finally(function(){
              btn.disabled = false;
              btn.textContent = '\uD83D\uDCC4 Download Paper & Answers';
            });
          }
          finishQuestionPaper();
        });
      }

      // PDF download button
      var pdfBtn = document.getElementById('pdfDownloadBtn');
      if (pdfBtn) {
        pdfBtn.addEventListener('click', async function(){
          var btn = this;
          btn.disabled = true;
          btn.textContent = 'Preparing...';

          var currentReviews = Array.prototype.slice.call(document.querySelectorAll('#reviewArea .review'));
          clearResultMathObserver();
          await Promise.all(currentReviews.map(function(review){
            return review._mathTypesetPromise || Promise.resolve();
          }));

          var qData = window.__questionsData;
          if (qData && Array.isArray(qData) && qData.length > 0) {
            var reviews = document.querySelectorAll('#reviewArea .review');
            for (var ri = 0; ri < reviews.length && ri < qData.length; ri++) {
              var review = reviews[ri];
              var q = qData[ri];
              if (window.MathJax && typeof window.MathJax.typesetClear === 'function') {
                window.MathJax.typesetClear([review]);
              }
              delete review.dataset.mathTypeset;
              var existingOpts = review.querySelector('.review-options');
              var newOptsHtml = window.buildReviewOptionsHtml(q);
              if (existingOpts) {
                existingOpts.outerHTML = newOptsHtml;
              } else {
                var details = review.querySelector('.review-details');
                var questionText = review.querySelector('.review-question-text');
                var insertAfter = questionText || review.querySelector('h3');
                if (insertAfter && newOptsHtml) {
                  var temp = document.createElement('div');
                  temp.innerHTML = newOptsHtml;
                  var firstChild = temp.firstChild;
                  if (firstChild) {
                    insertAfter.parentNode.insertBefore(firstChild, details || null);
                  }
                }
              }
            }
          }

          function doPrint(){
            window.print();
            setTimeout(function(){ btn.disabled = false; btn.textContent = '\uD83D\uDCC4 View Result in Printable Format'; }, 1000);
          }
          await typesetAllResultReviews();
          doPrint();
        });
      }

      // Typeset review cards only as they approach the viewport.
      setupLazyResultMathTypesetting();

    } catch(e) {
      console.error('Error rendering result page:', e);
      document.body.innerHTML = '<h1>Error rendering result</h1><pre>' + e.message + '</pre>';
    }
  }

function showPreviousResult(data){

    const maxMarks = data.maxMarks || (data.totalQuestions * 4);
    const savedQuestions = data.questions || [];
    const savedReviewHTML = data.reviewHTML || "";

    openResultPage(

        "Already Attempted",

        data.email,

        data.totalQuestions,

        data.attempted,

        data.score,

        maxMarks,

        data.percentage,

        data.timeTaken,

        savedReviewHTML,
        data.breakdownHTML || "",
        savedQuestions,
        data.sectionsData || []
    );
}

/* ========================================= */
/* TIMER */
/* ========================================= */

function updateTimerDisplay(){

    let h=Math.floor(totalSeconds/3600);

    let m=Math.floor((totalSeconds%3600)/60);

    let s=totalSeconds%60;

    document.getElementById("timer").innerHTML=

    `${String(h).padStart(2,'0')}:${
        String(m).padStart(2,'0')
    }:${
        String(s).padStart(2,'0')
    }`;
}

function startTimer(){

    /* PREVENT MULTIPLE TIMERS */

    if(timerInterval!==null)
        return;

    updateTimerDisplay();

    timerInterval = setInterval(()=>{

        if(submitted)
            return;

        totalSeconds--;

        updateTimerDisplay();

        saveProgress();

        if(totalSeconds<=0){

            clearInterval(timerInterval);

            timerInterval=null;

            submitTest(true);
        }

    },1000);
}

/* ========================================= */
/* START */
/* ========================================= */

/* document.addEventListener(

    "fullscreenchange",

    ()=>{

        if(submitted)
            return;

        if(!document.fullscreenElement){

            alert(
                "Fullscreen exited. Exam submitted."
            );

            submitTest();
        }
    }
); */

function restoreAnswers(){

    questions.forEach((q,index)=>{

        const ans =
        userAnswers[index];

        if(ans===null)
            return;

        /* SINGLE */

        if(q.type==="single"){

            const radios =
            document.querySelectorAll(
                `input[name="q${index}"]`
            );

            if(radios[ans]){

                radios[ans].checked=true;
            }
        }

        /* MULTI */

        else if(q.type==="multi"){

            ans.forEach(x=>{

                const checks =
                document.querySelectorAll(
                    `.multi${index}`
                );

                if(checks[x]){

                    checks[x].checked=true;
                }
            });
        }

        /* INTEGER */

        else if(q.type === "integer"){
            const input = document.querySelector(`#q${index} input[data-integer-answer="true"]`);
            if(input && /^[1-9]\d*$/.test(String(ans))){
                input.value = String(ans);
            }else{
                if(input) input.value = "";
                userAnswers[index] = null;
            }
        }

        /* NUMERICAL */

        else{

            const input =
            document.querySelector(
                `#q${index} input[data-numerical-answer="true"]`
            );

            if(input){

                input.value=ans;
            }
        }
    });
}

function initQuiz(){

    userAnswers = new Array(questions.length).fill(null);
    markedForReview = new Array(questions.length).fill(false);
    visited = new Array(questions.length).fill(false);
    visited[0] = true;
    renderQuestions();

    renderNav();

    for(let i=0;i<questions.length;i++){

        updateNavColor(i);
    }

    updateProgressBar();

    saveProgress();
}

function toggleTheme(){

    document.body.classList.toggle(
        "darkMode"
    );

    const dark =

    document.body.classList.contains(
        "darkMode"
    );

    localStorage.setItem(
        "theme",
        dark ? "dark" : "light"
    );

    updateThemeButtons();
}

function updateThemeButtons(){

    const dark =

    document.body.classList.contains(
        "darkMode"
    );

    const btns =

    document.querySelectorAll(
        "#themeBtn,#loginThemeBtn,#instructionsThemeBtn"
    );

    btns.forEach(btn=>{

        btn.innerHTML = dark ?

        "☀️"

        :

        "🌙";
    });
}

function applySavedTheme(){

    const savedTheme =

    localStorage.getItem(
        "theme"
    );

    if(savedTheme==="dark"){

        document.body.classList.add(
            "darkMode"
        );
    }

    else{

        document.body.classList.remove(
            "darkMode"
        );
    }

    updateThemeButtons();
}

window.onload = function(){

    applySavedTheme();
    initializeBrowserNotifications();

    bindFullscreenNudge();

    var params = new URLSearchParams(location.search);
    var emailInput = document.getElementById("emailInput");
    if(params.get("email") && emailInput) emailInput.value = params.get("email");
    if(document.body.dataset.page === "results"){
        loadResultTests().then(function(){
            var testSelect = document.getElementById("resultTestSelect");
            if(emailInput && emailInput.value && testSelect && testSelect.value) loadStudentResults();
        });
        return;
    }
    if(emailInput) emailInput.addEventListener("change", loadPortalData);
    loadPortalData();
};

/* ========================================= */
/* PROCTORING — CAMERA, MICROPHONE & SCREEN  */
/* ========================================= */

const LIVE_ICE_CONFIG = {
    iceServers: [{urls: "stun:stun.l.google.com:19302"}]
};
const LIVE_SYNC_INTERVAL = 1500;
const LIVE_ICE_TIMEOUT = 3000;

let livePeer = {
    camera: {pc: null, offerAt: 0, appliedAnswerAt: 0, offerSdp: ""},
    screen: {pc: null, offerAt: 0, appliedAnswerAt: 0, offerSdp: ""},
    requestAt: 0,
    syncTimer: null,
    busy: false
};

function proctoringReady(){
    return !!(proctorState.cameraStream && proctorState.audioStream && proctorState.screenStream);
}

function startProctoringSetup(afterSetup){
    proctorState.afterSetup = typeof afterSetup === "function" ? afterSetup : function(){};
    proctorState.email = currentEmail;

    document.getElementById("proctorCameraStep").style.display = "flex";
    document.getElementById("proctorAudioStep").style.display = "flex";
    document.getElementById("proctorScreenStep").style.display = "flex";
    document.getElementById("proctorIntro").textContent =
        proctorState.active
            ? "Screen sharing stopped, so the test timer is paused. Start sharing again to resume. Choose what to share in your browser’s screen-sharing dialog."
            : "This test is monitored live. Camera, microphone, and screen sharing are required. Choose what to share in your browser’s screen-sharing dialog.";

    updateProctorSetupState();
    document.getElementById("proctorOverlay").style.display = "flex";
}

function updateProctorSetupState(){
    const btn = document.getElementById("proctorContinueBtn");
    const warning = document.getElementById("proctorWarning");
    if(!btn || !warning) return;

    const camOk = !!proctorState.cameraStream;
    const audioOk = !!proctorState.audioStream;
    const screenOk = !!proctorState.screenStream;

    if(camOk && audioOk && screenOk){
        warning.textContent = "✅ Camera, microphone, and screen sharing are active.";
        warning.className = "proctor-warning ok";
        btn.textContent = proctorState.active ? "▶ Resume Test" : "▶ Continue to Instructions";
        btn.disabled = false;
    } else {
        const missing = [];
        if(!camOk) missing.push("camera");
        if(!audioOk) missing.push("microphone");
        if(!screenOk) missing.push("screen sharing");
        warning.textContent = "⚠️ " + missing.join(", ") +
            " required — the test will not start until all are enabled.";
        warning.className = "proctor-warning pending";
        btn.textContent = proctorState.active ? "🔒 Complete setup to resume" : "🔒 Complete proctoring setup to continue";
        btn.disabled = true;
    }
}

async function enableCamera(){
    const statusEl = document.getElementById("cameraStatus");
    statusEl.textContent = "Requesting permission...";
    statusEl.className = "proctor-status";

    try{
        if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
            throw new Error("Camera is not supported in this browser");
        }
        const stream = await navigator.mediaDevices.getUserMedia({
            video: {width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 30}},
            audio: false
        });
        proctorState.cameraStream = stream;
        proctorState.cameraDenied = false;

        stream.getVideoTracks().forEach(function(track){
            try{ track.contentHint = "motion"; } catch(err){}
        });

        const video = document.getElementById("proctorVideo");
        video.srcObject = stream;
        video.style.display = "block";
        video.play().catch(function(){});

        statusEl.textContent = "✅ Camera enabled";
        statusEl.className = "proctor-status ok";

        stream.getVideoTracks().forEach(function(track){
            track.addEventListener("ended", function(){
                proctorState.cameraStream = null;
                const el = document.getElementById("cameraStatus");
                if(el){
                    el.textContent = "⚠️ Camera stopped";
                    el.className = "proctor-status bad";
                }
                proctorEvent("camera-stopped", "Camera was turned off");
                closeLivePeer("camera");
                refreshProctorBadge();
            });
        });
    } catch(err){
        proctorState.cameraDenied = true;
        statusEl.textContent = "⚠️ Camera blocked (" + (err && err.name ? err.name : "error") + ")";
        statusEl.className = "proctor-status bad";
        proctorEvent("camera-denied", "Student did not allow the camera");
    }

    updateProctorSetupState();
}

async function enableMicrophone(){
    const statusEl = document.getElementById("audioStatus");
    statusEl.textContent = "Requesting permission...";
    statusEl.className = "proctor-status";

    try{
        if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
            throw new Error("Microphone is not supported in this browser");
        }
        const stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
        proctorState.audioStream = stream;
        proctorState.audioDenied = false;

        statusEl.textContent = "✅ Microphone enabled";
        statusEl.className = "proctor-status ok";

        stream.getAudioTracks().forEach(function(track){
            track.addEventListener("ended", function(){
                proctorState.audioStream = null;
                const el = document.getElementById("audioStatus");
                if(el){
                    el.textContent = "⚠️ Microphone stopped";
                    el.className = "proctor-status bad";
                }
                proctorEvent("audio-stopped", "Microphone was turned off");
                refreshProctorBadge();
            });
        });
    } catch(err){
        proctorState.audioDenied = true;
        statusEl.textContent = "⚠️ Microphone blocked (" + (err && err.name ? err.name : "error") + ")";
        statusEl.className = "proctor-status bad";
        proctorEvent("audio-denied", "Student did not allow the microphone");
    }

    updateProctorSetupState();
}

async function enableScreenShare(){
    const statusEl = document.getElementById("screenStatus");
    statusEl.textContent = "Choose what to share in the browser dialog…";
    statusEl.className = "proctor-status";

    try{
        if(!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia){
            throw new Error("Screen sharing is not supported in this browser");
        }

        /* Called directly from the button click so the browser can show its native
           screen, window, or tab picker. Do not constrain which surface is shared. */
        const stream = await navigator.mediaDevices.getDisplayMedia({
            video: {frameRate: {ideal: 10, max: 15}},
            audio: false
        });
        const previousStream = proctorState.screenStream;
        proctorState.screenStream = stream;
        stream.getVideoTracks().forEach(function(track){
            try{ track.contentHint = "detail"; } catch(err){}
            track.addEventListener("ended", function(){ onScreenShareEnded(stream); });
        });
        if(previousStream && previousStream !== stream){
            previousStream.getTracks().forEach(function(track){ track.stop(); });
        }

        statusEl.textContent = "✅ Screen sharing active";
        statusEl.className = "proctor-status ok";
        refreshProctorBadge();
    } catch(err){
        if(proctorState.screenStream){
            statusEl.textContent = "✅ Existing screen share is still active";
            statusEl.className = "proctor-status ok";
        } else {
            statusEl.textContent = err && err.name === "NotAllowedError"
                ? "Screen sharing was cancelled or blocked"
                : "⚠️ Screen sharing unavailable";
            statusEl.className = "proctor-status bad";
            proctorEvent("screen-share-denied", "Student did not start screen sharing");
        }
    }

    updateProctorSetupState();
}

function onScreenShareEnded(endedStream){
    if(!proctorState.screenStream || proctorState.screenStream !== endedStream) return;
    proctorState.screenStream = null;
    closeLivePeer("screen");

    const statusEl = document.getElementById("screenStatus");
    if(statusEl){
        statusEl.textContent = "⚠️ Screen sharing stopped";
        statusEl.className = "proctor-status bad";
    }
    proctorEvent("screen-share-stopped", "Student stopped screen sharing");
    refreshProctorBadge();
    updateProctorSetupState();

    /* Pause the exam clock until the student starts sharing again. */
    if(proctorState.active && !submitted){
        registerProctorSession();
        if(timerInterval !== null){
            clearInterval(timerInterval);
            timerInterval = null;
        }
        startProctoringSetup(function(){ startTimer(); });
    }
}

function finishProctorSetup(){
    console.log("finishProctorSetup called. Ready:", proctoringReady());
    updateProctorSetupState();
    if(!proctoringReady()){
        console.log("Not ready yet");
        return;
    }

    document.getElementById("proctorOverlay").style.display = "none";
    console.log("Proctor overlay hidden");

    if(!proctorState.active){
        startProctoringCapture();
    } else {
        registerProctorSession();
        publishLiveOffer("screen");
        refreshProctorBadge();
    }

    const callback = proctorState.afterSetup;
    proctorState.afterSetup = null;
    if(typeof callback === "function") {
        console.log("Executing callback");
        callback();
    } else {
        console.log("No callback to execute!");
    }
}

function startProctoringCapture(){
    if(proctorState.active) return;
    proctorState.active = true;
    proctorState.email = currentEmail;

    registerProctorSession();
    refreshProctorBadge();
    startLiveStreaming();

    proctorState.heartbeatTimer = setInterval(proctorHeartbeat, 5000);

    document.addEventListener("visibilitychange", onProctorVisibilityChange);
    document.addEventListener("fullscreenchange", onProctorFullscreenChange);
}

function registerProctorSession(){
    if(!proctorState.email) return;
    fetch("/api/proctoring/register", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
            email: proctorState.email,
            camera: !!proctorState.cameraStream,
            screen: !!proctorState.screenStream,
            audio: !!proctorState.audioStream
        })
    }).catch(function(){});
}

/* ========================================= */
/* LIVE STREAM (WebRTC)                      */
/* ========================================= */

function waitForIceGathering(pc, timeout){
    return new Promise(function(resolve){
        if(pc.iceGatheringState === "complete"){
            resolve();
            return;
        }

        let finished = false;
        const finish = function(){
            if(finished) return;
            finished = true;
            pc.removeEventListener("icegatheringstatechange", onChange);
            resolve();
        };
        const onChange = function(){
            if(pc.iceGatheringState === "complete") finish();
        };

        pc.addEventListener("icegatheringstatechange", onChange);
        setTimeout(finish, timeout);
    });
}

function createLivePeer(kind){
    closeLivePeer(kind);

    const stream = kind === "camera" ? proctorState.cameraStream
        : kind === "screen" ? proctorState.screenStream : null;
    if(!stream || typeof RTCPeerConnection === "undefined") return null;

    const pc = new RTCPeerConnection(LIVE_ICE_CONFIG);
    stream.getVideoTracks().forEach(function(track){ pc.addTrack(track, stream); });

    if(kind === "camera" && proctorState.audioStream){
        proctorState.audioStream.getAudioTracks().forEach(function(track){
            pc.addTrack(track, proctorState.audioStream);
        });
    }

    livePeer[kind].pc = pc;
    return pc;
}

async function publishLiveOffer(kind){
    if(!proctorState.active) return;

    const state = livePeer[kind];
    const pc = createLivePeer(kind);
    if(!pc || !state) return;

    try{
        await pc.setLocalDescription(await pc.createOffer());
        await waitForIceGathering(pc, LIVE_ICE_TIMEOUT);

        state.offerSdp = pc.localDescription.sdp;

        const res = await fetch("/api/live/offer", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({email: proctorState.email, kind: kind, sdp: state.offerSdp})
        });
        const data = await res.json();
        state.offerAt = data.offerAt || Date.now();
    } catch(err){
        state.offerAt = 0;
    }
}

function startLiveStreaming(){
    if(livePeer.syncTimer) clearInterval(livePeer.syncTimer);

    publishLiveOffer("camera");
    publishLiveOffer("screen");

    livePeer.syncTimer = setInterval(syncLiveSignals, LIVE_SYNC_INTERVAL);
}

async function syncLiveSignals(){
    if(!proctorState.active || livePeer.busy) return;
    livePeer.busy = true;

    try{
        const res = await fetch("/api/live/sync/" + encodeURIComponent(proctorState.email));
        const data = await res.json();

        if(data.requestAt && data.requestAt > livePeer.requestAt){
            livePeer.requestAt = data.requestAt;
            await publishLiveOffer("camera");
            await publishLiveOffer("screen");
        }

        if(data.answers){
            for(const kind of ["camera", "screen"]){
                const answer = data.answers[kind];
                if(!answer || !answer.sdp) continue;

                const state = livePeer[kind];
                if(!state || !state.pc || state.offerAt !== answer.offerAt) continue;

                /* One viewer per offer: ignore repeat answers so extra admin panels
                   cannot make the stream restart in a loop. A reloaded panel asks
                   for a fresh offer through /api/live/request instead. */
                if(state.appliedAnswerAt) continue;

                try{
                    await state.pc.setRemoteDescription({type: "answer", sdp: answer.sdp});
                    state.appliedAnswerAt = answer.at;
                } catch(err){}
            }
        }
    } catch(err){
    } finally {
        livePeer.busy = false;
    }
}

function closeLivePeer(kind){
    const state = livePeer[kind];
    if(!state) return;

    if(state.pc){
        try{ state.pc.close(); } catch(err){}
    }
    state.pc = null;
    state.appliedAnswerAt = 0;
}

function stopLiveStreaming(){
    if(livePeer.syncTimer){
        clearInterval(livePeer.syncTimer);
        livePeer.syncTimer = null;
    }

    closeLivePeer("camera");
    closeLivePeer("screen");

    livePeer.requestAt = 0;
    livePeer.busy = false;
}

function proctorHeartbeat(){
    if(!proctorState.email) return;
    fetch("/api/proctoring/heartbeat", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({email: proctorState.email})
    }).catch(function(){});
}

function proctorEvent(type, message){
    if(!proctorState.email) return;
    fetch("/api/proctoring/event", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({email: proctorState.email, type: type, message: message})
    }).catch(function(){});
}

function onProctorVisibilityChange(){
    if(!proctorState.active) return;
    if(document.hidden){
        proctorEvent("tab-switch", "Student left the exam tab");
    } else {
        proctorEvent("tab-return", "Student returned to the exam tab");
    }
}

function onProctorFullscreenChange(){
    if(!proctorState.active) return;
    if(!document.fullscreenElement){
        proctorEvent("fullscreen-exit", "Student exited fullscreen mode");
    }
}

function refreshProctorBadge(){
    const badge = document.getElementById("proctorBadge");
    if(!badge) return;
    const parts = [];
    if(proctorState.cameraStream) parts.push("📷");
    if(proctorState.audioStream) parts.push("🎤");
    if(proctorState.screenStream) parts.push("🖥️");
    if(proctorState.active && parts.length > 0){
        badge.textContent = "🔴 Proctoring active " + parts.join(" ");
        badge.style.display = "block";
    } else {
        badge.style.display = "none";
    }
}

function stopProctoring(notifyServer){
    /* Set inactive before stopping tracks, since stopping fires their ended events. */
    proctorState.active = false;
    if(proctorState.heartbeatTimer){
        clearInterval(proctorState.heartbeatTimer);
        proctorState.heartbeatTimer = null;
    }

    stopLiveStreaming();

    document.removeEventListener("visibilitychange", onProctorVisibilityChange);
    document.removeEventListener("fullscreenchange", onProctorFullscreenChange);

    const streamsToStop = [proctorState.cameraStream, proctorState.audioStream, proctorState.screenStream];
    proctorState.cameraStream = null;
    proctorState.audioStream = null;
    proctorState.screenStream = null;
    streamsToStop.forEach(function(stream){
        if(stream && stream.getTracks){
            stream.getTracks().forEach(function(track){ track.stop(); });
        }
    });
    const screenStatus = document.getElementById("screenStatus");
    if(screenStatus){
        screenStatus.textContent = "Not enabled";
        screenStatus.className = "proctor-status";
    }

    const cameraVideo = document.getElementById("proctorVideo");
    if(cameraVideo) cameraVideo.srcObject = null;
    refreshProctorBadge();

    if(notifyServer && proctorState.email){
        fetch("/api/proctoring/stop", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({email: proctorState.email})
        }).catch(function(){});
    }
}

/* ========================================= */
/* HELP CHAT (STUDENT)                       */
/* ========================================= */

let chatState = {
    email: "",
    open: false,
    unread: 0,
    timer: null,
    lastSignature: ""
};

function setupStudentChat(email){
    chatState.email = email || currentEmail || "";
    const widget = document.getElementById("chatWidget");
    if(!widget || !chatState.email) return;

    widget.style.display = "block";

    if(chatState.timer) clearInterval(chatState.timer);
    chatState.timer = setInterval(refreshStudentChat, 4000);
    refreshStudentChat();
}

function toggleChatPanel(){
    chatState.open = !chatState.open;
    const panel = document.getElementById("chatPanel");
    if(panel) panel.style.display = chatState.open ? "flex" : "none";

    if(chatState.open){
        chatState.unread = 0;
        renderChatUnread();
        refreshStudentChat();
        setTimeout(function(){
            const input = document.getElementById("chatPanelInput");
            if(input) input.focus();
        }, 60);
    }
}

function refreshStudentChat(){
    if(!chatState.email) return;

    const url = "/api/chat/messages/" + encodeURIComponent(chatState.email) +
        "?viewer=student" + (chatState.open ? "&markRead=1" : "");

    fetch(url).then(function(r){ return r.json(); }).then(function(data){
        renderStudentChatMessages(data.messages || []);
        chatState.unread = chatState.open ? 0 : (data.unread || 0);
        renderChatUnread();
    }).catch(function(){});
}

function renderStudentChatMessages(messages){
    const box = document.getElementById("chatPanelMessages");
    if(!box) return;

    const signature = messages.map(function(m){ return m.id + ":" + m.at; }).join("|");
    if(signature === chatState.lastSignature) return;
    chatState.lastSignature = signature;

    if(messages.length === 0){
        box.innerHTML = '<div class="chat-empty">No messages yet. Ask the exam conductor if you need help.</div>';
        return;
    }

    box.innerHTML = messages.map(function(m){
        const mine = m.from === "student";
        return '<div class="chat-msg ' + (mine ? "chat-msg-student" : "chat-msg-admin") + '">' +
            '<div class="chat-msg-text">' + escHtml(m.message) + '</div>' +
            '<div class="chat-msg-time">' + (mine ? "You" : "Conductor") + " · " +
            new Date(m.at).toLocaleTimeString() + '</div>' +
            '</div>';
    }).join("");

    box.scrollTop = box.scrollHeight;
}

function sendStudentChat(){
    const input = document.getElementById("chatPanelInput");
    if(!input || !chatState.email) return;

    const text = input.value.trim();
    if(!text) return;
    input.value = "";

    fetch("/api/chat/send", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({email: chatState.email, from: "student", message: text})
    }).then(function(){ refreshStudentChat(); }).catch(function(){});
}

function renderChatUnread(){
    const badge = document.getElementById("chatUnreadBadge");
    if(!badge) return;

    if(chatState.unread > 0){
        badge.textContent = chatState.unread > 9 ? "9+" : String(chatState.unread);
        badge.style.display = "inline-block";
    } else {
        badge.style.display = "none";
    }
}

function stopStudentChat(){
    if(chatState.timer){
        clearInterval(chatState.timer);
        chatState.timer = null;
    }
    chatState.open = false;
    chatState.unread = 0;
    chatState.lastSignature = "";

    const widget = document.getElementById("chatWidget");
    if(widget) widget.style.display = "none";
    const panel = document.getElementById("chatPanel");
    if(panel) panel.style.display = "none";
}
