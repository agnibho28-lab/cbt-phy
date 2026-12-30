const express = require("express");
const crypto = require("crypto");

const fs = require("fs");
const path = require("path");

const app = express();

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");

app.use(express.json({limit:"50mb"}));
app.use(express.static(PUBLIC_DIR));
app.get("/", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});
app.get("/results", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "results.html"));
});

const FILE = path.join(__dirname, "emails.txt");
const QUESTIONS_FILE = path.join(__dirname, "questions.json");
const SECTIONS_FILE = path.join(__dirname, "sections.json");
const CONFIG_FILE = path.join(__dirname, "config.json");
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
if(!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, {recursive: true});
const TESTS_FILE = path.join(DATA_DIR, "tests.json");
const SUBMISSIONS_FILE = path.join(DATA_DIR, "submissions.json");
const NOTIFICATION_STATE_FILE = path.join(DATA_DIR, "notification-state.json");
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@ammocktest.in";
const ADMIN_API_PASSWORD = process.env.ADMIN_PASSWORD || "agni@8261#";
const ADMIN_SESSIONS = new Map();

/* ======================== */
/* HELPERS */
/* ======================== */

function readJSON(file, defaultData){
    if(!fs.existsSync(file)){
        fs.writeFileSync(file, JSON.stringify(defaultData, null, 2));
        return defaultData;
    }
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch(e){
        return defaultData;
    }
}

function writeJSON(file, data){
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function readTests(){
    const data = readJSON(TESTS_FILE, {tests: [], migrationComplete: false});
    if(!Array.isArray(data.tests)) data.tests = [];
    if(data.tests.length){
        if(!data.migrationComplete){
            data.migrationComplete = true;
            writeJSON(TESTS_FILE, data);
        }
        return data;
    }
    if(data.migrationComplete) return data;

    const legacyQuestions = readJSON(QUESTIONS_FILE, {questions: []}).questions || [];
    const legacySections = readJSON(SECTIONS_FILE, {sections: []}).sections || [];
    const legacyConfig = readJSON(CONFIG_FILE, DEFAULT_CONFIG);
    data.tests = legacyQuestions.length ? [{
            id: "test-legacy",
            title: "Main Test",
            description: "",
            status: "open",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            questions: legacyQuestions,
            sections: legacySections,
            config: {...DEFAULT_CONFIG, ...legacyConfig},
            resultsChecked: false,
            resultsPublished: false
        }] : [];
    data.migrationComplete = true;
    writeJSON(TESTS_FILE, data);
    return data;
}

function saveTests(data){
    data.migrationComplete = true;
    writeJSON(TESTS_FILE, data);
}

function findTest(data, id){
    return data.tests.find(test => String(test.id) === String(id));
}

function invalidateTestPublications(test){
    test.resultsChecked = false;
    test.resultsPublished = false;
    test.questionPaperPublished = false;
    test.answerKeyPublished = false;
    delete test.resultsPublishedAt;
    delete test.questionPaperPublishedAt;
    delete test.answerKeyPublishedAt;
}

function questionProgressId(question, index){
    return question && question.id != null ? String(question.id) : "question-index-" + index;
}

function orderedTestSections(test){
    return (test.sections || []).map((section, index) => ({section, index})).sort((a, b) => {
        const aOrder = Number(a.section.order);
        const bOrder = Number(b.section.order);
        const aRank = Number.isFinite(aOrder) && aOrder > 0 ? aOrder : a.index + 1;
        const bRank = Number.isFinite(bOrder) && bOrder > 0 ? bOrder : b.index + 1;
        return aRank - bRank || a.index - b.index;
    }).map(entry => entry.section);
}

function orderedTestQuestions(test){
    const sections = orderedTestSections(test);
    const sectionRanks = new Map();
    const subsectionRanks = new Map();
    const subsectionTypeRanks = new Map();

    sections.forEach((section, sectionRank) => {
        const sectionId = String(section.id);
        sectionRanks.set(sectionId, sectionRank);
        let subsectionIds;
        if(Array.isArray(section.subsections) && section.subsections.length){
            subsectionIds = section.subsections.map(subsection => String(subsection.id));
            subsectionTypeRanks.set(sectionId, new Map());
            section.subsections.forEach((subsection, index) => {
                const type = String(subsection.type || subsection.id);
                if(!subsectionTypeRanks.get(sectionId).has(type)) subsectionTypeRanks.get(sectionId).set(type, index);
            });
        }else{
            subsectionIds = Array.isArray(section.subsectionOrder) && section.subsectionOrder.length
                ? section.subsectionOrder.map(String)
                : ["single", "multi", "numerical"];
        }
        subsectionRanks.set(sectionId, new Map(subsectionIds.map((id, index) => [id, index])));
    });

    return (test.questions || []).map((question, index) => ({question, index})).sort((a, b) => {
        const aSectionId = String(a.question.sectionId == null ? "" : a.question.sectionId);
        const bSectionId = String(b.question.sectionId == null ? "" : b.question.sectionId);
        const aSectionRank = sectionRanks.has(aSectionId) ? sectionRanks.get(aSectionId) : Number.MAX_SAFE_INTEGER;
        const bSectionRank = sectionRanks.has(bSectionId) ? sectionRanks.get(bSectionId) : Number.MAX_SAFE_INTEGER;
        if(aSectionRank !== bSectionRank) return aSectionRank - bSectionRank;

        const aRanks = subsectionRanks.get(aSectionId);
        const bRanks = subsectionRanks.get(bSectionId);
        const aKey = String(a.question.subsection || a.question.type || "other");
        const bKey = String(b.question.subsection || b.question.type || "other");
        let aSubRank = aRanks && aRanks.has(aKey) ? aRanks.get(aKey) : undefined;
        let bSubRank = bRanks && bRanks.has(bKey) ? bRanks.get(bKey) : undefined;
        if(aSubRank == null){
            const typeRanks = subsectionTypeRanks.get(aSectionId);
            aSubRank = typeRanks && typeRanks.has(String(a.question.type)) ? typeRanks.get(String(a.question.type)) : Number.MAX_SAFE_INTEGER;
        }
        if(bSubRank == null){
            const typeRanks = subsectionTypeRanks.get(bSectionId);
            bSubRank = typeRanks && typeRanks.has(String(b.question.type)) ? typeRanks.get(String(b.question.type)) : Number.MAX_SAFE_INTEGER;
        }
        return aSubRank - bSubRank || a.index - b.index;
    }).map(entry => entry.question);
}

function getAdminTest(req, res){
    const data = readTests();
    const test = findTest(data, req.params.testId);
    if(!test){
        res.status(404).json({error: "Test not found"});
        return null;
    }
    return {data, test};
}

function publicTestMetadata(test){
    return {
        id: test.id,
        title: test.title,
        description: test.description || "",
        status: test.status,
        examDuration: (test.config && test.config.examDuration) || 5400,
        questionCount: (test.questions || []).length,
        createdAt: test.createdAt,
        resultsPublished: !!test.resultsPublished,
        resultsPublishedAt: test.resultsPublishedAt || null,
        questionPaperPublished: !!test.questionPaperPublished,
        questionPaperPublishedAt: test.questionPaperPublishedAt || null,
        answerKeyPublished: !!test.answerKeyPublished,
        answerKeyPublishedAt: test.answerKeyPublishedAt || null
    };
}

function readSubmissions(){
    const data = readJSON(SUBMISSIONS_FILE, {submissions: []});
    if(!Array.isArray(data.submissions)) data.submissions = [];
    return data;
}

function saveSubmissions(data){
    writeJSON(SUBMISSIONS_FILE, data);
}

function readNotificationState(){
    const state = readJSON(NOTIFICATION_STATE_FILE, {clearedAt: null});
    return state && typeof state === "object" ? state : {clearedAt: null};
}

function formatElapsedTime(seconds){
    const value = Math.max(0, Number(seconds) || 0);
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const remainder = value % 60;
    return hours + " hr " + minutes + " min " + remainder + " sec";
}

function isPositiveIntegerAnswer(value){
    return /^[1-9]\d*$/.test(String(value == null ? "" : value).trim());
}

function gradeSubmissionQuestion(question, response){
    const total = question.totalMarks != null ? Number(question.totalMarks) : 4;
    const negative = question.negativeMarks != null ? Number(question.negativeMarks) : 1;
    const unanswered = response == null || response === "" || (Array.isArray(response) && response.length === 0);
    if(unanswered) return {marks: 0, status: "UNANSWERED", totalMarks: total};

    if(question.type === "single"){
        const selected = Number(response);
        const correct = Number(question.answer);
        return selected === correct
            ? {marks: total, status: "CORRECT", totalMarks: total}
            : {marks: -negative, status: "WRONG", totalMarks: total};
    }

    if(question.type === "multi"){
        const selected = Array.isArray(response) ? response.map(Number) : [];
        const correct = Array.isArray(question.answer) ? question.answer.map(Number) : [];
        const hasWrong = selected.some(index => !correct.includes(index));
        if(hasWrong) return {marks: -negative, status: "WRONG", totalMarks: total};
        if(selected.length === correct.length && correct.every(index => selected.includes(index))){
            return {marks: total, status: "CORRECT", totalMarks: total};
        }
        return {marks: 1, status: "PARTIALLY CORRECT", totalMarks: total};
    }

    if(question.type === "integer" && !isPositiveIntegerAnswer(response)){
        return {marks: -negative, status: "WRONG", totalMarks: total};
    }

    if(question.type === "numerical" || question.type === "integer"){
        const isCorrect = typeof question.answer === "string"
            ? String(response).trim() === question.answer.trim()
            : Number(response) === Number(question.answer);
        return isCorrect
            ? {marks: total, status: "CORRECT", totalMarks: total}
            : {marks: -negative, status: "WRONG", totalMarks: total};
    }

    return {marks: 0, status: "UNANSWERED", totalMarks: total};
}

function checkStoredSubmission(submission){
    const questionResults = [];
    const sectionMarks = {};
    const subsectionMarks = {};
    let score = 0;
    let maxMarks = 0;
    let attempted = 0;

    (submission.questionsSnapshot || []).forEach((question, index) => {
        const response = submission.answers[index];
        const result = gradeSubmissionQuestion(question, response);
        score += result.marks;
        maxMarks += result.totalMarks;
        if(response != null && response !== "" && !(Array.isArray(response) && response.length === 0)) attempted++;

        const sectionId = String(question.sectionId);
        const section = (submission.sectionsSnapshot || []).find(item => String(item.id) === sectionId);
        if(!sectionMarks[sectionId]) sectionMarks[sectionId] = {name: section ? section.name : "Unassigned", total: 0, max: 0};
        sectionMarks[sectionId].total += result.marks;
        sectionMarks[sectionId].max += result.totalMarks;

        const subsectionId = question.subsection || question.type || "other";
        const subsectionKey = sectionId + "_" + subsectionId;
        if(!subsectionMarks[subsectionKey]){
            const subsection = section && (section.subsections || []).find(item => String(item.id) === String(subsectionId));
            subsectionMarks[subsectionKey] = {
                sectionId: sectionId,
                sectionName: section ? section.name : "Unassigned",
                subId: subsectionId,
                subLabel: subsection ? subsection.label : subsectionId,
                total: 0,
                max: 0
            };
        }
        subsectionMarks[subsectionKey].total += result.marks;
        subsectionMarks[subsectionKey].max += result.totalMarks;
        questionResults.push(result);
    });

    submission.score = score;
    submission.maxMarks = maxMarks;
    submission.percentage = maxMarks ? Math.round((score / maxMarks) * 10000) / 100 : 0;
    submission.attempted = attempted;
    submission.totalQuestions = (submission.questionsSnapshot || []).length;
    submission.timeTaken = formatElapsedTime(submission.timeTakenSeconds);
    submission.questionResults = questionResults;
    submission.sectionMarks = sectionMarks;
    submission.subsectionMarks = subsectionMarks;
    submission.status = "checked";
    submission.checkedAt = new Date().toISOString();
    return submission;
}

function requireAdminApi(req, res, next){
    const token = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const expiresAt = ADMIN_SESSIONS.get(token);
    if(!token || !expiresAt || expiresAt <= Date.now()){
        if(token) ADMIN_SESSIONS.delete(token);
        return res.status(401).json({error: "Admin sign-in required"});
    }
    next();
}

/* TESTS AND SEPARATE RESULT PUBLICATION */
app.post("/api/admin/login", (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if(email !== ADMIN_EMAIL.toLowerCase() || password !== ADMIN_API_PASSWORD){
        return res.status(401).json({error: "Invalid email or password"});
    }
    const token = crypto.randomBytes(32).toString("hex");
    ADMIN_SESSIONS.set(token, Date.now() + (8 * 60 * 60 * 1000));
    res.json({success: true, token});
});
app.use("/api/admin/tests", requireAdminApi);
app.use("/api/results", requireAdminApi);
app.delete("/api/admin/student-data", requireAdminApi, (req, res) => {
    const submissions = readSubmissions();
    const testsData = readTests();
    const legacyResults = fs.existsSync(FILE)
        ? fs.readFileSync(FILE, "utf8").split("--------------------------------").filter(block => block.trim()).length
        : 0;
    const previousClearTime = Date.parse(readNotificationState().clearedAt || "") || 0;
    const notificationCount = testsData.tests.filter(test => test.status === "open" &&
        (Date.parse(test.updatedAt || test.createdAt || "") || 0) > previousClearTime).length +
        submissions.submissions.filter(item => item.resultsPublished &&
            (Date.parse(item.checkedAt || "") || 0) > previousClearTime).length;

    saveSubmissions({submissions: []});
    fs.writeFileSync(FILE, "", "utf8");
    testsData.tests.forEach(test => {
        test.resultsChecked = false;
        test.resultsPublished = false;
        delete test.resultsPublishedAt;
    });
    saveTests(testsData);
    writeJSON(NOTIFICATION_STATE_FILE, {clearedAt: new Date().toISOString()});

    res.json({
        success: true,
        submissionsCleared: submissions.submissions.length,
        legacyResultsCleared: legacyResults,
        notificationsCleared: notificationCount
    });
});
app.get("/api/admin/tests", (req, res) => {
    const data = readTests();
    const submissions = readSubmissions().submissions;
    res.json(data.tests.map(test => ({
        ...publicTestMetadata(test),
        description: test.description || "",
        sections: orderedTestSections(test),
        config: test.config || DEFAULT_CONFIG,
        resultsChecked: !!test.resultsChecked,
        resultsPublished: !!test.resultsPublished,
        submissionCount: submissions.filter(item => String(item.testId) === String(test.id)).length
    })));
});

app.post("/api/admin/tests", (req, res) => {
    const data = readTests();
    const title = String(req.body.title || "").trim();
    if(!title) return res.status(400).json({error: "Test name is required"});
    const config = readJSON(CONFIG_FILE, DEFAULT_CONFIG);
    const test = {
        id: "test-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7),
        title: title.slice(0, 120),
        description: String(req.body.description || "").slice(0, 500),
        status: "draft",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        questions: [],
        sections: [],
        config: {...DEFAULT_CONFIG, ...config},
        resultsChecked: false,
        resultsPublished: false
    };
    data.tests.push(test);
    saveTests(data);
    res.json({success: true, test: publicTestMetadata(test)});
});

app.get("/api/admin/tests/:testId", (req, res) => {
    const found = getAdminTest(req, res);
    if(found) res.json(found.test);
});

app.put("/api/admin/tests/:testId", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const {data, test} = found;
    if(req.body.title != null){
        const title = String(req.body.title).trim();
        if(!title) return res.status(400).json({error: "Test name is required"});
        test.title = title.slice(0, 120);
    }
    if(req.body.description != null) test.description = String(req.body.description).slice(0, 500);
    if(req.body.status != null){
        if(!["draft", "open", "closed"].includes(req.body.status)) return res.status(400).json({error: "Invalid test status"});
        if(req.body.status === "open" && (!test.questions || test.questions.length === 0)) return res.status(400).json({error: "Add questions before opening this test"});
        test.status = req.body.status;
    }
    if(req.body.config && typeof req.body.config === "object") test.config = {...(test.config || DEFAULT_CONFIG), ...req.body.config};
    test.updatedAt = new Date().toISOString();
    saveTests(data);
    res.json({success: true, test: publicTestMetadata(test)});
});

app.post("/api/admin/tests/:testId/publish-paper", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const mode = String(req.body.mode || "");
    if(!["paper", "answer-key"].includes(mode)) return res.status(400).json({error: "Choose paper or answer-key publication"});
    if(!found.test.questions || found.test.questions.length === 0) return res.status(400).json({error: "Add questions before publishing this paper"});
    const now = new Date().toISOString();
    if(mode === "paper" || !found.test.questionPaperPublished){
        found.test.questionPaperPublished = true;
        found.test.questionPaperPublishedAt = now;
    }
    if(mode === "answer-key"){
        found.test.answerKeyPublished = true;
        found.test.answerKeyPublishedAt = now;
    }
    found.test.updatedAt = now;
    saveTests(found.data);
    res.json({success: true, test: publicTestMetadata(found.test)});
});

app.delete("/api/admin/tests/:testId", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const {data, test} = found;
    data.tests = data.tests.filter(item => String(item.id) !== String(test.id));
    const submissions = readSubmissions();
    const before = submissions.submissions.length;
    submissions.submissions = submissions.submissions.filter(item => String(item.testId) !== String(test.id));
    saveSubmissions(submissions);
    saveTests(data);
    res.json({success: true, title: test.title, submissionsRemoved: before - submissions.submissions.length});
});

app.get("/api/public/tests", (req, res) => {
    const email = String(req.query.email || "").trim().toLowerCase();
    const submissions = readSubmissions().submissions;
    const tests = readTests().tests.filter(test => test.status !== "draft").map(test => ({
        ...publicTestMetadata(test),
        submitted: !!email && submissions.some(item => String(item.testId) === String(test.id) && item.email === email)
    }));
    res.json(tests);
});

app.get("/api/public/tests/:testId", (req, res) => {
    const test = findTest(readTests(), req.params.testId);
    if(!test || test.status !== "open") return res.status(404).json({error: "This test is not open"});
    const rawQuestions = test.questions || [];
    const safeQuestions = orderedTestQuestions(test).map(question => {
        const copy = {...question};
        delete copy.answer;
        return copy;
    });
    res.json({
        id: test.id,
        title: test.title,
        description: test.description || "",
        questions: safeQuestions,
        legacyQuestionOrder: rawQuestions.map(questionProgressId),
        sections: orderedTestSections(test),
        config: test.config || DEFAULT_CONFIG
    });
});

app.get("/api/public/tests/:testId/paper", (req, res) => {
    const test = findTest(readTests(), req.params.testId);
    if(!test) return res.status(404).json({error: "Test not found"});
    const mode = String(req.query.mode || "paper");
    if(mode === "paper" && !test.questionPaperPublished) return res.status(404).json({error: "The question paper has not been published"});
    if(mode === "answer-key" && !test.answerKeyPublished) return res.status(404).json({error: "The answer key has not been published"});
    if(!["paper", "answer-key"].includes(mode)) return res.status(400).json({error: "Unknown paper type"});
    const questions = orderedTestQuestions(test).map(question => {
        const copy = {...question};
        if(mode === "paper") delete copy.answer;
        return copy;
    });
    res.json({id: test.id, title: test.title, mode, questions, sections: orderedTestSections(test)});
});

app.get("/api/public/tests/:testId/submission-status", (req, res) => {
    const email = String(req.query.email || "").trim().toLowerCase();
    const existing = readSubmissions().submissions.find(item => String(item.testId) === String(req.params.testId) && item.email === email);
    res.json({submitted: !!existing, resultsPublished: !!(existing && existing.resultsPublished)});
});

app.post("/api/public/tests/:testId/submissions", (req, res) => {
    const data = readTests();
    const test = findTest(data, req.params.testId);
    if(!test || test.status === "draft") return res.status(404).json({error: "This test is not available"});
    const email = String(req.body.email || "").trim().toLowerCase();
    const answers = req.body.answers;
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({error: "A valid email is required"});
    const orderedQuestions = orderedTestQuestions(test);
    if(!Array.isArray(answers) || answers.length !== orderedQuestions.length) return res.status(400).json({error: "The submitted response does not match this test"});

    const submissionData = readSubmissions();
    const existingSubmission = submissionData.submissions.find(item => String(item.testId) === String(test.id) && item.email === email);
    if(existingSubmission) return res.json({success: true, alreadySubmitted: true, submissionId: existingSubmission.id});
    const submission = {
        id: "submission-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7),
        testId: test.id,
        testTitle: test.title,
        email: email,
        answers: answers,
        timeTakenSeconds: Math.max(0, Number(req.body.timeTakenSeconds) || 0),
        submittedAt: new Date().toISOString(),
        status: "submitted",
        resultsPublished: false,
        questionsSnapshot: JSON.parse(JSON.stringify(orderedQuestions)),
        sectionsSnapshot: JSON.parse(JSON.stringify(orderedTestSections(test)))
    };
    submissionData.submissions.push(submission);
    saveSubmissions(submissionData);
    test.resultsChecked = false;
    if(test.resultsPublished){
        test.resultsPublished = false;
        delete test.resultsPublishedAt;
    }
    test.updatedAt = new Date().toISOString();
    saveTests(data);
    res.json({success: true, submissionId: submission.id});
});

app.post("/api/admin/tests/:testId/check", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const {data, test} = found;
    const submissions = readSubmissions();
    const testSubmissions = submissions.submissions.filter(item => String(item.testId) === String(test.id));
    testSubmissions.forEach(checkStoredSubmission);
    test.resultsChecked = true;
    test.checkedAt = new Date().toISOString();
    saveSubmissions(submissions);
    saveTests(data);
    res.json({success: true, checked: testSubmissions.length});
});

app.post("/api/admin/tests/:testId/publish-results", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const {data, test} = found;
    if(!test.resultsChecked) return res.status(409).json({error: "Check the submissions before publishing results"});
    test.resultsPublished = true;
    test.resultsPublishedAt = new Date().toISOString();
    saveTests(data);
    const submissions = readSubmissions();
    submissions.submissions.forEach(item => {
        if(String(item.testId) === String(test.id) && item.status === "checked") item.resultsPublished = true;
    });
    saveSubmissions(submissions);
    res.json({success: true, published: true});
});

app.get("/api/admin/tests/:testId/submissions", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const submissions = readSubmissions().submissions
        .filter(item => String(item.testId) === String(found.test.id))
        .map(item => ({
            id: item.id,
            email: item.email,
            status: item.status,
            score: item.score,
            maxMarks: item.maxMarks,
            percentage: item.percentage,
            attempted: item.attempted,
            totalQuestions: item.totalQuestions,
            timeTaken: item.timeTaken,
            submittedAt: item.submittedAt
        }));
    res.json(submissions);
});

app.get("/api/public/results", (req, res) => {
    const email = String(req.query.email || "").trim().toLowerCase();
    const testId = String(req.query.testId || "").trim();
    if(!email) return res.status(400).json({error: "Email is required"});
    if(!testId) return res.status(400).json({error: "Select a test"});
    const tests = readTests().tests;
    const published = readSubmissions().submissions.filter(item => {
        const test = findTest({tests}, item.testId);
        return item.email === email && String(item.testId) === testId && item.resultsPublished && test && test.resultsPublished;
    }).map(item => {
        const test = findTest({tests}, item.testId);
        return {
            id: item.id,
            testId: item.testId,
            testTitle: item.testTitle,
            email: item.email,
            score: item.score,
            maxMarks: item.maxMarks,
            percentage: item.percentage,
            attempted: item.attempted,
            totalQuestions: item.totalQuestions,
            timeTaken: item.timeTaken,
            answers: item.answers,
            questionResults: item.questionResults,
            sectionMarks: item.sectionMarks,
            subsectionMarks: item.subsectionMarks,
            questions: item.questionsSnapshot,
            sectionsData: item.sectionsSnapshot,
            publishedAt: test.resultsPublishedAt || item.checkedAt
        };
    });
    res.json(published);
});

app.get("/api/public/notifications", (req, res) => {
    const tests = readTests().tests;
    const clearedAt = Date.parse(readNotificationState().clearedAt || "") || 0;
    const notifications = [];
    const addPublicationNotice = (test, type, title, at) => {
        if(!at || (Date.parse(at) || 0) <= clearedAt) return;
        notifications.push({
            id: type + "-" + test.id + "-" + (Date.parse(at) || String(at)),
            type: type,
            testId: test.id,
            title: title,
            message: title,
            at: at,
            url: "/results?testId=" + encodeURIComponent(test.id),
            paperMode: type === "answer-key" ? "answer-key" : (type === "question-paper" ? "paper" : null),
            actionLabel: type === "result" ? "View result" : (type === "answer-key" ? "Download answer key PDF" : "Download question paper PDF")
        });
    };
    tests.filter(test => test.status === "open").forEach(test => {
        const at = test.updatedAt || test.createdAt;
        if((Date.parse(at || "") || 0) > clearedAt){
            notifications.push({id: "test-" + test.id, type: "test", testId: test.id, title: "New test available", message: test.title, at: at});
        }
    });
    tests.forEach(test => {
        if(test.questionPaperPublished) addPublicationNotice(test, "question-paper", 'Question paper of "' + test.title + '" is live.', test.questionPaperPublishedAt);
        if(test.answerKeyPublished) addPublicationNotice(test, "answer-key", 'Answer key of "' + test.title + '" is live.', test.answerKeyPublishedAt);
        if(test.resultsPublished) addPublicationNotice(test, "result", 'Result of "' + test.title + '" is live.', test.resultsPublishedAt);
    });
    notifications.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    res.json(notifications);
});

/* Namespaced admin content APIs keep every test's question set independent. */
app.get("/api/admin/tests/:testId/sections", (req, res) => {
    const found = getAdminTest(req, res);
    if(found) res.json((found.test.sections || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)));
});

app.post("/api/admin/tests/:testId/sections", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const name = String(req.body.name || "").trim();
    if(!name) return res.status(400).json({error: "Section name is required"});
    const list = found.test.sections || (found.test.sections = []);
    const id = list.reduce((max, section) => Math.max(max, Number(section.id) || 0), 0) + 1;
    const order = list.reduce((max, section) => Math.max(max, Number(section.order) || 0), 0) + 1;
    const section = {id, name, order};
    list.push(section);
    invalidateTestPublications(found.test);
    found.test.updatedAt = new Date().toISOString();
    saveTests(found.data);
    res.json({success: true, section});
});

app.put("/api/admin/tests/:testId/sections/reorder", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    if(!Array.isArray(req.body.orderedIds)) return res.status(400).json({error: "orderedIds array required"});
    (found.test.sections || []).forEach(section => {
        const index = req.body.orderedIds.indexOf(section.id);
        if(index !== -1) section.order = index + 1;
    });
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true});
});

app.put("/api/admin/tests/:testId/sections/:sectionId", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const id = Number(req.params.sectionId);
    const index = (found.test.sections || []).findIndex(section => Number(section.id) === id);
    if(index === -1) return res.status(404).json({error: "Section not found"});
    found.test.sections[index] = {...found.test.sections[index], ...req.body, id};
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true, section: found.test.sections[index]});
});

app.delete("/api/admin/tests/:testId/sections/:sectionId", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const id = Number(req.params.sectionId);
    found.test.sections = (found.test.sections || []).filter(section => Number(section.id) !== id);
    found.test.questions = (found.test.questions || []).map(question => Number(question.sectionId) === id ? {...question, sectionId: null} : question);
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true});
});

app.get("/api/admin/tests/:testId/questions", (req, res) => {
    const found = getAdminTest(req, res);
    if(found) res.json(found.test.questions || []);
});

app.put("/api/admin/tests/:testId/marks", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const supportedTypes = ["single", "numerical", "integer", "multi"];
    const marks = req.body && req.body.marks;
    if(!marks || typeof marks !== "object" || Array.isArray(marks)){
        return res.status(400).json({error: "A marks object is required"});
    }
    const normalized = {};
    for(const type of supportedTypes){
        const entry = marks[type];
        if(!entry || typeof entry !== "object") return res.status(400).json({error: "Enter correct and incorrect marks for SCQ, numerical, integer, and MCQ"});
        const totalMarks = Number(entry.totalMarks);
        const negativeMarks = Number(entry.negativeMarks);
        if(!Number.isFinite(totalMarks) || totalMarks < 0 || !Number.isFinite(negativeMarks) || negativeMarks < 0){
            return res.status(400).json({error: "Marks must be valid non-negative numbers"});
        }
        normalized[type] = {totalMarks, negativeMarks};
    }
    const questions = found.test.questions || [];
    const counts = {single: 0, numerical: 0, integer: 0, multi: 0};
    questions.forEach(question => {
        const type = String(question.type || "");
        if(!normalized[type]) return;
        question.totalMarks = normalized[type].totalMarks;
        question.negativeMarks = normalized[type].negativeMarks;
        counts[type]++;
    });
    const updated = Object.values(counts).reduce((sum, count) => sum + count, 0);
    if(!updated) return res.status(400).json({error: "This test has no SCQ, numerical, integer, or MCQ questions to update"});
    const submissionsData = readSubmissions();
    let submissionsAffected = 0;
    (submissionsData.submissions || []).forEach(submission => {
        if(String(submission.testId) !== String(found.test.id)) return;
        let snapshotChanged = false;
        (submission.questionsSnapshot || []).forEach(question => {
            const type = String(question.type || "");
            if(!normalized[type]) return;
            question.totalMarks = normalized[type].totalMarks;
            question.negativeMarks = normalized[type].negativeMarks;
            snapshotChanged = true;
        });
        if(!snapshotChanged) return;
        submissionsAffected++;
        submission.resultsPublished = false;
        if(submission.status === "checked"){
            submission.status = "submitted";
            ["score", "maxMarks", "percentage", "attempted", "totalQuestions", "timeTaken", "questionResults", "sectionMarks", "subsectionMarks", "checkedAt"].forEach(key => delete submission[key]);
        }
    });
    if(submissionsAffected) saveSubmissions(submissionsData);
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true, updated, counts, submissionsAffected});
});

app.post("/api/admin/tests/:testId/questions", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const question = {...req.body};
    if(question.type === "integer" && !isPositiveIntegerAnswer(question.answer)) return res.status(400).json({error: "Integer answers must be positive whole numbers"});
    const list = found.test.questions || (found.test.questions = []);
    question.id = list.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
    list.push(question);
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true, question});
});

app.put("/api/admin/tests/:testId/questions/:questionId", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const id = Number(req.params.questionId);
    const index = (found.test.questions || []).findIndex(question => Number(question.id) === id);
    if(index === -1) return res.status(404).json({error: "Question not found"});
    if(req.body.type === "integer" && !isPositiveIntegerAnswer(req.body.answer)) return res.status(400).json({error: "Integer answers must be positive whole numbers"});
    found.test.questions[index] = {...req.body, id};
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true, question: found.test.questions[index]});
});

app.delete("/api/admin/tests/:testId/questions/:questionId", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    const id = Number(req.params.questionId);
    found.test.questions = (found.test.questions || []).filter(question => Number(question.id) !== id);
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true});
});

app.post("/api/admin/tests/:testId/questions/bulk", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    if(!Array.isArray(req.body.questions)) return res.status(400).json({error: "questions array required"});
    const invalidIntegerQuestion = req.body.questions.find(question => question && question.question && question.type === "integer" && !isPositiveIntegerAnswer(question.answer));
    if(invalidIntegerQuestion) return res.status(400).json({error: "Integer answers must be positive whole numbers"});
    const list = found.test.questions || (found.test.questions = []);
    let id = list.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
    let imported = 0;
    req.body.questions.forEach(question => {
        if(!question || !question.question) return;
        list.push({...question, id: ++id});
        imported++;
    });
    invalidateTestPublications(found.test);
    saveTests(found.data);
    res.json({success: true, imported});
});

app.get("/api/admin/tests/:testId/config", (req, res) => {
    const found = getAdminTest(req, res);
    if(found) res.json({...DEFAULT_CONFIG, ...(found.test.config || {})});
});

app.put("/api/admin/tests/:testId/config", (req, res) => {
    const found = getAdminTest(req, res);
    if(!found) return;
    found.test.config = {...DEFAULT_CONFIG, ...(found.test.config || {}), ...req.body};
    saveTests(found.data);
    res.json({success: true, config: found.test.config});
});

/* ======================== */
/* CONFIG API */
/* ======================== */

const DEFAULT_CONFIG = {
    examDuration: 5400,
    proctoringEnabled: true,
    autoScreenRecord: false
};

app.get("/api/config", (req, res) => {
    const config = readJSON(CONFIG_FILE, DEFAULT_CONFIG);
    res.json(config);
});

app.put("/api/config", (req, res) => {
    const current = readJSON(CONFIG_FILE, DEFAULT_CONFIG);
    const updated = {...current, ...req.body};
    writeJSON(CONFIG_FILE, updated);
    res.json({success: true, config: updated});
});

/* ======================== */
/* SECTIONS API */
/* ======================== */

app.get("/api/sections", (req, res) => {
    const data = readJSON(SECTIONS_FILE, {sections: []});
    data.sections.sort((a,b) => a.order - b.order);
    res.json(data.sections);
});

app.post("/api/sections", (req, res) => {
    const data = readJSON(SECTIONS_FILE, {sections: []});
    const {name} = req.body;
    if(!name || !name.trim()){
        return res.status(400).json({error: "Section name is required"});
    }
    const maxId = data.sections.reduce((m, s) => Math.max(m, s.id), 0);
    const maxOrder = data.sections.reduce((m, s) => Math.max(m, s.order || 0), 0);
    const section = {id: maxId + 1, name: name.trim(), order: maxOrder + 1};
    data.sections.push(section);
    writeJSON(SECTIONS_FILE, data);
    res.json({success: true, section});
});

app.put("/api/sections/reorder", (req, res) => {
    const data = readJSON(SECTIONS_FILE, {sections: []});
    const {orderedIds} = req.body;
    if(!Array.isArray(orderedIds)) return res.status(400).json({error: "orderedIds array required"});
    data.sections.forEach(s => {
        const idx = orderedIds.indexOf(s.id);
        if(idx !== -1) s.order = idx + 1;
    });
    writeJSON(SECTIONS_FILE, data);
    res.json({success: true});
});

app.put("/api/sections/:id", (req, res) => {
    const data = readJSON(SECTIONS_FILE, {sections: []});
    const id = parseInt(req.params.id);
    const index = data.sections.findIndex(s => s.id === id);
    if(index === -1) return res.status(404).json({error: "Section not found"});
    data.sections[index] = {...data.sections[index], ...req.body, id};
    writeJSON(SECTIONS_FILE, data);
    res.json({success: true, section: data.sections[index]});
});

app.delete("/api/sections/:id", (req, res) => {
    const data = readJSON(SECTIONS_FILE, {sections: []});
    const id = parseInt(req.params.id);
    data.sections = data.sections.filter(s => s.id !== id);
    writeJSON(SECTIONS_FILE, data);
    const qData = readJSON(QUESTIONS_FILE, {questions: []});
    qData.questions = qData.questions.map(q => 
        q.sectionId === id ? {...q, sectionId: null} : q
    );
    writeJSON(QUESTIONS_FILE, qData);
    res.json({success: true});
});

/* ======================== */
/* QUESTIONS API */
/* ======================== */

app.get("/api/questions", (req, res) => {
    const data = readJSON(QUESTIONS_FILE, {questions: []});
    const {sectionId} = req.query;
    let result = data.questions;
    if(sectionId) {
        result = result.filter(q => q.sectionId === parseInt(sectionId));
    }
    res.json(result.map(question => {
        const safe = {...question};
        delete safe.answer;
        return safe;
    }));
});

/* ADD QUESTION */app.post("/api/questions", (req, res) => {
    const data = readJSON(QUESTIONS_FILE, {questions: []});
    const q = req.body;
    const maxId = data.questions.reduce((max, item) => Math.max(max, item.id), 0);
    q.id = maxId + 1;
    data.questions.push(q);
    writeJSON(QUESTIONS_FILE, data);
    res.json({success: true, question: q});
});

app.put("/api/questions/:id", (req, res) => {
    const data = readJSON(QUESTIONS_FILE, {questions: []});
    const id = parseInt(req.params.id);
    const index = data.questions.findIndex(q => q.id === id);
    if(index === -1) return res.status(404).json({error: "Question not found"});
    data.questions[index] = {...req.body, id};
    writeJSON(QUESTIONS_FILE, data);
    res.json({success: true, question: data.questions[index]});
});

app.delete("/api/questions/:id", (req, res) => {
    const data = readJSON(QUESTIONS_FILE, {questions: []});
    const id = parseInt(req.params.id);
    data.questions = data.questions.filter(q => q.id !== id);
    writeJSON(QUESTIONS_FILE, data);
    res.json({success: true});
});

/* BULK IMPORT */

app.post("/api/questions/bulk", (req, res) => {
    const data = readJSON(QUESTIONS_FILE, {questions: []});
    const {questions} = req.body;
    if(!Array.isArray(questions)) return res.status(400).json({error: "questions array required"});
    let maxId = data.questions.reduce((max, item) => Math.max(max, item.id), 0);
    let imported = 0;
    questions.forEach(q => {
        if(!q.question) return;
        maxId++;
        data.questions.push({...q, id: maxId});
        imported++;
    });
    writeJSON(QUESTIONS_FILE, data);
    res.json({success: true, imported});
});

/* CHECK EMAIL */

app.post("/check-email", (req, res) => {
    const email = req.body.email;
    if(!fs.existsSync(FILE)) fs.writeFileSync(FILE, "");
    const data = fs.readFileSync(FILE, "utf8");
    const exists = data.includes(email);
    res.json({exists});
});

app.post("/save-result", (req, res) => {
    const result = req.body;
    const line = `\nEMAIL : ${result.email}\nSCORE : ${result.score}\nPERCENTAGE : ${result.percentage}%\nTIME : ${result.timeTaken}\n--------------------------------\n`;
    fs.appendFileSync(FILE, line);
    console.log("NEW SUBMISSION:\n" + line);
    res.json({success: true});
});

/* GET /api/results — parse emails.txt into structured JSON */

app.get("/api/results", (req, res) => {
    if(!fs.existsSync(FILE)){
        return res.json([]);
    }
    const data = fs.readFileSync(FILE, "utf8");
    const blocks = data.split("--------------------------------").filter(b => b.trim());
    const results = blocks.map(block => {
        const lines = block.trim().split("\n").map(l => l.trim());
        const emailLine = lines.find(l => l.startsWith("EMAIL :"));
        const scoreLine = lines.find(l => l.startsWith("SCORE :"));
        const pctLine = lines.find(l => l.startsWith("PERCENTAGE :"));
        const timeLine = lines.find(l => l.startsWith("TIME :"));
        if(!emailLine) return null;
        return {
            email: emailLine.replace("EMAIL :", "").trim(),
            score: scoreLine ? scoreLine.replace("SCORE :", "").trim() : "",
            percentage: pctLine ? pctLine.replace("PERCENTAGE :", "").trim() : "",
            time: timeLine ? timeLine.replace("TIME :", "").trim() : ""
        };
    }).filter(r => r !== null);
    res.json(results);
});

/* DELETE /api/results/:email — remove all submissions for a given email */

app.delete("/api/results/:email", (req, res) => {
    const emailToRemove = req.params.email.toLowerCase().trim();
    if(!fs.existsSync(FILE)){
        return res.json({success: true, removed: 0});
    }
    const data = fs.readFileSync(FILE, "utf8");
    const blocks = data.split("--------------------------------").filter(b => b.trim());
    const remaining = blocks.filter(block => {
        const emailLine = block.split("\n").find(l => l.trim().toLowerCase().startsWith("email :"));
        if(!emailLine) return true;
        const email = emailLine.replace(/EMAIL :/i, "").trim().toLowerCase();
        return email !== emailToRemove;
    });
    const removedCount = blocks.length - remaining.length;
    if(remaining.length > 0){
        fs.writeFileSync(FILE, "\n\n" + remaining.join("\n\n--------------------------------\n\n") + "\n\n--------------------------------\n");
    } else {
        fs.writeFileSync(FILE, "");
    }
    res.json({success: true, removed: removedCount});
});

/* ======================== */
/* PROCTORING (CAMERA / MICROPHONE / SCREEN SHARE) */
/* ======================== */

const PROCTOR_ONLINE_MS = 15000;
const PROCTOR_MAX_EVENTS = 60;
const proctorSessions = new Map();

function createLiveState(){
    return {
        requestAt: 0,
        camera: {offer: null, offerAt: 0, answer: null, answerAt: 0},
        screen: {offer: null, offerAt: 0, answer: null, answerAt: 0}
    };
}

function getProctorSession(email, create){
    const key = String(email || "").trim().toLowerCase();
    if(!key) return null;
    let session = proctorSessions.get(key);
    if(!session && create){
        session = {
            email: key,
            startedAt: Date.now(),
            lastSeen: Date.now(),
            stopped: false,
            sources: {camera: false, screen: false, audio: false},
            live: createLiveState(),
            events: []
        };
        proctorSessions.set(key, session);
    }
    return session || null;
}

function addProctorEvent(session, type, message){
    session.events.push({
        at: Date.now(),
        type: String(type || "event").slice(0, 40),
        message: String(message || "").slice(0, 200)
    });
    if(session.events.length > PROCTOR_MAX_EVENTS){
        session.events = session.events.slice(-PROCTOR_MAX_EVENTS);
    }
}

app.post("/api/proctoring/register", (req, res) => {
    const {email, camera, screen, audio} = req.body || {};
    const session = getProctorSession(email, true);
    if(!session) return res.status(400).json({error: "email required"});
    const nextSources = {camera: !!camera, screen: !!screen, audio: !!audio};
    if(session.sources.screen && !nextSources.screen){
        session.live.screen = {offer: null, offerAt: 0, answer: null, answerAt: 0};
    }
    session.sources = nextSources;
    session.lastSeen = Date.now();
    session.stopped = false;
    if(!session.events.some(e => e.type === "started")){
        addProctorEvent(session, "started", "Started the test with proctoring");
    }
    res.json({success: true});
});

app.post("/api/proctoring/heartbeat", (req, res) => {
    const session = getProctorSession((req.body || {}).email, false);
    if(!session) return res.json({success: true});
    session.lastSeen = Date.now();
    res.json({success: true});
});

app.post("/api/proctoring/event", (req, res) => {
    const {email, type, message} = req.body || {};
    const session = getProctorSession(email, true);
    if(!session) return res.status(400).json({error: "email required"});
    addProctorEvent(session, type, message);
    session.lastSeen = Date.now();
    res.json({success: true});
});

app.post("/api/proctoring/stop", (req, res) => {
    const session = getProctorSession((req.body || {}).email, false);
    if(!session) return res.json({success: true});
    session.stopped = true;
    session.lastSeen = Date.now();
    session.live = createLiveState();
    addProctorEvent(session, "stopped", "Proctoring stopped");
    res.json({success: true});
});

app.get("/api/proctoring/students", (req, res) => {
    const now = Date.now();
    const list = Array.from(proctorSessions.values()).map(session => ({
        email: session.email,
        startedAt: session.startedAt,
        lastSeen: session.lastSeen,
        lastSeenAgo: Math.max(0, Math.round((now - session.lastSeen) / 1000)),
        online: !session.stopped && (now - session.lastSeen) < PROCTOR_ONLINE_MS,
        stopped: session.stopped,
        sources: session.sources,
        live: {
            camera: {offerAt: session.live.camera.offerAt, answered: !!session.live.camera.answer},
            screen: {offerAt: session.live.screen.offerAt, answered: !!session.live.screen.answer}
        },
        events: session.events.slice(-10)
    }));
    list.sort((a, b) => (Number(b.online) - Number(a.online)) || (b.lastSeen - a.lastSeen));
    res.json(list);
});

app.delete("/api/proctoring/students/:email", (req, res) => {
    const key = String(req.params.email || "").trim().toLowerCase();
    proctorSessions.delete(key);
    res.json({success: true});
});

/* ======================== */
/* HELP CHAT */
/* ======================== */

const CHAT_MAX_MESSAGES = 200;
const CHAT_MAX_LENGTH = 1000;
const chatThreads = new Map();

function getChatThread(email, create){
    const key = String(email || "").trim().toLowerCase();
    if(!key) return null;
    let thread = chatThreads.get(key);
    if(!thread && create){
        thread = {email: key, messages: [], updatedAt: Date.now(), nextId: 1};
        chatThreads.set(key, thread);
    }
    return thread || null;
}

app.post("/api/chat/send", (req, res) => {
    const {email, from, message} = req.body || {};
    const thread = getChatThread(email, true);
    if(!thread) return res.status(400).json({error: "email required"});

    const sender = from === "admin" ? "admin" : "student";
    const text = String(message || "").trim().slice(0, CHAT_MAX_LENGTH);
    if(!text) return res.status(400).json({error: "message required"});

    const entry = {
        id: thread.nextId++,
        from: sender,
        message: text,
        at: Date.now(),
        readByStudent: sender === "student",
        readByAdmin: sender === "admin"
    };
    thread.messages.push(entry);
    if(thread.messages.length > CHAT_MAX_MESSAGES){
        thread.messages = thread.messages.slice(-CHAT_MAX_MESSAGES);
    }
    thread.updatedAt = entry.at;

    if(sender === "student"){
        const session = getProctorSession(email, false);
        if(session){
            addProctorEvent(session, "chat", "Student asked for help: " + text.slice(0, 120));
        }
    }

    res.json({success: true, message: entry});
});

app.get("/api/chat/messages/:email", (req, res) => {
    const thread = getChatThread(req.params.email, false);
    const viewer = req.query.viewer === "admin" ? "admin" : "student";
    const markRead = req.query.markRead === "1";
    if(!thread) return res.json({messages: [], unread: 0});

    if(markRead){
        thread.messages.forEach(m => {
            if(viewer === "admin" && m.from === "student") m.readByAdmin = true;
            if(viewer === "student" && m.from === "admin") m.readByStudent = true;
        });
    }

    const unread = thread.messages.filter(m => viewer === "admin"
        ? (m.from === "student" && !m.readByAdmin)
        : (m.from === "admin" && !m.readByStudent)
    ).length;

    res.json({messages: thread.messages.slice(-100), unread});
});

app.get("/api/chat/threads", (req, res) => {
    const list = Array.from(chatThreads.values()).map(thread => {
        const last = thread.messages[thread.messages.length - 1];
        return {
            email: thread.email,
            updatedAt: thread.updatedAt,
            unread: thread.messages.filter(m => m.from === "student" && !m.readByAdmin).length,
            lastMessage: last ? last.message : "",
            lastFrom: last ? last.from : null
        };
    });
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    res.json(list);
});

/* ======================== */
/* LIVE VIDEO / AUDIO SIGNALING */
/* ======================== */

app.post("/api/live/offer", (req, res) => {
    const {email, kind, sdp} = req.body || {};
    if(kind !== "camera" && kind !== "screen"){
        return res.status(400).json({error: "kind must be camera or screen"});
    }
    if(typeof sdp !== "string" || sdp.length < 20){
        return res.status(400).json({error: "sdp required"});
    }
    const session = getProctorSession(email, true);
    if(!session) return res.status(400).json({error: "email required"});
    if(!session.live) session.live = createLiveState();

    session.live[kind] = {offer: sdp, offerAt: Date.now(), answer: null, answerAt: 0};
    session.lastSeen = Date.now();
    res.json({success: true, offerAt: session.live[kind].offerAt});
});

app.get("/api/live/pending", (req, res) => {
    const list = [];
    proctorSessions.forEach(session => {
        if(session.stopped || !session.live) return;
        ["camera", "screen"].forEach(kind => {
            const state = session.live[kind];
            if(state && state.offer){
                list.push({email: session.email, kind, offerAt: state.offerAt, answered: !!state.answer});
            }
        });
    });
    res.json(list);
});

app.get("/api/live/offer/:email/:kind", (req, res) => {
    const session = getProctorSession(req.params.email, false);
    const kind = req.params.kind;
    const state = session && session.live ? session.live[kind] : null;
    if(!state || !state.offer) return res.status(404).json({error: "no offer"});
    res.json({email: session.email, kind, offerAt: state.offerAt, sdp: state.offer});
});

app.post("/api/live/answer", (req, res) => {
    const {email, kind, sdp, offerAt} = req.body || {};
    if(kind !== "camera" && kind !== "screen"){
        return res.status(400).json({error: "kind must be camera or screen"});
    }
    if(typeof sdp !== "string" || sdp.length < 20){
        return res.status(400).json({error: "sdp required"});
    }
    const session = getProctorSession(email, false);
    const state = session && session.live ? session.live[kind] : null;
    if(!state || !state.offer) return res.status(409).json({error: "no active offer"});
    if(offerAt && offerAt !== state.offerAt){
        return res.status(409).json({error: "stale offer"});
    }
    state.answer = sdp;
    state.answerAt = Date.now();
    res.json({success: true, answerAt: state.answerAt});
});

app.get("/api/live/sync/:email", (req, res) => {
    const session = getProctorSession(req.params.email, false);
    if(!session || !session.live){
        return res.json({requestAt: 0, answers: {camera: null, screen: null}});
    }
    session.lastSeen = Date.now();

    const answerFor = state => state.answer
        ? {sdp: state.answer, at: state.answerAt, offerAt: state.offerAt}
        : null;

    res.json({
        requestAt: session.live.requestAt,
        answers: {
            camera: answerFor(session.live.camera),
            screen: answerFor(session.live.screen)
        }
    });
});

app.post("/api/live/request", (req, res) => {
    const session = getProctorSession((req.body || {}).email, true);
    if(!session) return res.status(400).json({error: "email required"});
    if(!session.live) session.live = createLiveState();
    session.live.requestAt = Date.now();
    session.lastSeen = Date.now();
    res.json({success: true, requestAt: session.live.requestAt});
});

app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running at http://localhost:${PORT}`);
    console.log(`Admin panel at http://localhost:${PORT}/admin`);
});
