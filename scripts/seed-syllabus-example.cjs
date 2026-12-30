/**
 * Seed example curriculum + topics so the parent app Syllabus screen has data.
 * Idempotent: safe to run again (unique keys on curriculum + topics).
 *   node scripts/seed-syllabus-example.cjs
 */
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const envPath = path.join(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^"|"$/g, "");
  }
}

const EXAMPLES = [
  {
    className: "Grade 3",
    subjectCode: "MATH101",
    title: "Grade 3 Mathematics Curriculum",
    description: "Example syllabus for Grade 3 Mathematics",
    topics: [
      [1, "Numbers up to 10,000", "Place value and expanded form", "Read and write 4-digit numbers; identify the place value of each digit and write numbers in expanded form.", "Read, write and compare numbers up to 10,000; identify place value of each digit", 6],
      [1, "Numbers up to 10,000", "Addition and subtraction", "Add and subtract 4-digit numbers with and without regrouping, and solve simple word problems.", "Add and subtract numbers up to 10,000 accurately; solve everyday word problems", 5],
      [2, "Multiplication", "Tables 2 to 10", "Build fluency with multiplication tables from 2 to 10 and use them in mental maths.", "Recall multiplication facts up to 10 x 10", 6],
      [2, "Multiplication", "Multiplying 2-digit numbers", "Multiply a 2-digit number by a 1-digit number using place value and carrying.", "Multiply 2-digit numbers by a 1-digit number with confidence", 6],
      [3, "Fractions", "Halves, thirds and quarters", "Recognise equal parts of a whole and name halves, thirds and quarters of shapes and sets.", "Identify and write fractions for halves, thirds and quarters", 5],
    ],
  },
  {
    className: "Grade 3",
    subjectCode: "ENG101",
    title: "Grade 3 English Curriculum",
    description: "Example syllabus for Grade 3 English Language",
    topics: [
      [1, "Reading and Comprehension", "Story reading and retelling", "Read short stories aloud with expression and retell the main events in order.", "Read fluently and retell a story in own words", 5],
      [1, "Reading and Comprehension", "Finding the main idea", "Identify the main idea and supporting details in short passages.", "Find the main idea and key details in a paragraph", 4],
      [2, "Grammar", "Nouns and pronouns", "Recognise common and proper nouns; use pronouns correctly in sentences.", "Use nouns and pronouns correctly in spoken and written sentences", 5],
      [2, "Grammar", "Simple present tense", "Use the simple present tense for habits and facts with correct subject-verb agreement.", "Form correct simple present tense sentences", 5],
      [3, "Writing", "Writing simple sentences", "Write complete sentences with capital letters and full stops.", "Write grammatically correct simple sentences", 4],
    ],
  },
  {
    className: "Grade 1",
    subjectCode: "MATH101",
    title: "Grade 1 Mathematics Curriculum",
    description: "Example syllabus for Grade 1 Mathematics",
    topics: [
      [1, "Numbers 1 to 100", "Counting and comparing", "Count forwards and backwards up to 100 and compare numbers using more, less and equal.", "Count, read and compare numbers up to 100", 6],
      [1, "Numbers 1 to 100", "Before, after and between", "Find the number before, after and between given numbers up to 100.", "Identify before, after and between numbers", 4],
      [2, "Addition and Subtraction", "Sums up to 20", "Add two single-digit numbers with sums up to 20 using counters and number lines.", "Add numbers with sums up to 20", 6],
      [2, "Addition and Subtraction", "Subtraction within 20", "Subtract numbers within 20 using objects, pictures and number lines.", "Subtract numbers within 20", 6],
    ],
  },
  {
    className: "Kindergarten",
    subjectCode: "ENG101",
    title: "Kindergarten English Curriculum",
    description: "Example syllabus for Kindergarten English",
    topics: [
      [1, "Letters and Sounds", "Recognising A to Z", "Recognise and name capital and small letters of the alphabet.", "Identify all capital and small letters", 8],
      [1, "Letters and Sounds", "Beginning sounds", "Match pictures with their beginning letter sounds.", "Say the beginning sound of common words", 6],
      [2, "Rhymes and Stories", "Nursery rhymes", "Listen to, join in and act out simple nursery rhymes.", "Recite short rhymes with actions", 5],
    ],
  },
  {
    className: "Grade 8",
    subjectCode: "PHY101",
    title: "Grade 8 Physics Curriculum",
    description: "Example syllabus for Grade 8 Physics",
    topics: [
      [1, "Measurements", "Physical quantities and units", "Distinguish base and derived quantities and use SI units correctly.", "Identify physical quantities and their SI units", 4],
      [1, "Measurements", "Measuring instruments", "Use a metre rule, vernier callipers and a stopwatch to take accurate readings.", "Take accurate readings with common measuring instruments", 5],
      [2, "Motion", "Speed and velocity", "Define speed and velocity, calculate them and distinguish scalar from vector quantities.", "Calculate speed and velocity and explain their difference", 5],
      [2, "Motion", "Distance-time graphs", "Interpret distance-time graphs to describe motion and find speed from the gradient.", "Read and interpret distance-time graphs", 4],
    ],
  },
];

(async () => {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  try {
    const [years] = await db.query("SELECT id, name FROM academic_years WHERE status='Active' ORDER BY id DESC LIMIT 1");
    if (!years.length) throw new Error("No active academic year found.");
    const sessionId = years[0].id;
    console.log("Active session:", years[0].name, "(id " + sessionId + ")");

    let curricula = 0, topics = 0;
    for (const ex of EXAMPLES) {
      const [classes] = await db.query("SELECT id FROM classes WHERE name=? LIMIT 1", [ex.className]);
      const [subjects] = await db.query("SELECT id FROM subjects WHERE code=? LIMIT 1", [ex.subjectCode]);
      if (!classes.length) { console.warn("SKIP: class not found:", ex.className); continue; }
      if (!subjects.length) { console.warn("SKIP: subject not found:", ex.subjectCode); continue; }

      const classId = classes[0].id, subjectId = subjects[0].id;
      await db.query(
        "INSERT INTO curriculum (academic_session_id, class_id, subject_id, curriculum_title, description, status) VALUES (?,?,?,?,?,'Active') ON DUPLICATE KEY UPDATE curriculum_title=VALUES(curriculum_title), description=VALUES(description), status='Active'",
        [sessionId, classId, subjectId, ex.title, ex.description],
      );
      const [curRows] = await db.query("SELECT id FROM curriculum WHERE academic_session_id=? AND class_id=? AND subject_id=?", [sessionId, classId, subjectId]);
      const curriculumId = curRows[0].id;
      curricula += 1;

      for (const [chapterNo, chapterTitle, topicTitle, description, objectives, classesCount] of ex.topics) {
        await db.query(
          "INSERT INTO curriculum_topics (curriculum_id, chapter_number, chapter_title, topic_title, description, learning_objectives, estimated_classes, status) VALUES (?,?,?,?,?,?,?,'Active') ON DUPLICATE KEY UPDATE chapter_title=VALUES(chapter_title), description=VALUES(description), learning_objectives=VALUES(learning_objectives), estimated_classes=VALUES(estimated_classes), status='Active'",
          [curriculumId, chapterNo, chapterTitle, topicTitle, description, objectives, classesCount],
        );
        topics += 1;
      }
      console.log("Seeded " + ex.className + " / " + ex.subjectCode + ": " + ex.topics.length + " topics");
    }
    console.log("Done. Curricula: " + curricula + ", topics: " + topics);
  } finally {
    await db.end();
  }
})().catch((err) => { console.error("Seed failed:", err.message); process.exit(1); });
