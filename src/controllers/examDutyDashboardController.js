const User = require('../models/User');
const Session = require('../models/ExamDutySession');
const Record = require('../models/ExamDutyRecord');
const { getFacultyDutyRows } = require('./examDutyController');

const dhakaDate = (date = new Date()) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', year:'numeric', month:'2-digit', day:'2-digit',
  }).formatToParts(date).map(({ type, value }) => [type,value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};

exports.getDashboardDuties = async (req,res) => {
  res.set('Cache-Control','no-store');
  try {
    const teacher = await User.findOne({_id:req.user.userId,role:'teacher'}).select('name shortCode');
    if (!teacher) return res.status(403).json({message:'Teacher profile not found.'});
    if (!String(teacher.shortCode || '').trim()) {
      return res.status(422).json({message:'Add your faculty short code to load your exam duties.'});
    }
    const today = dhakaDate();
    // Only inspect sessions with records dated today or later. This avoids
    // requesting every archived routine from the browser, and preserves
    // chained changes/proxies through the existing effective-duty resolver.
    const sessionIds = await Record.distinct('session',{date:{$gte:today}});
    const sessions = await Session.find({_id:{$in:sessionIds}}).select('_id name season year examType').lean();
    const duties = [];
    // Bound fan-out on the database.
    for (let i=0; i<sessions.length; i+=4) {
      const batch = sessions.slice(i,i+4);
      const results = await Promise.all(batch.map(async session => {
        const rows = await getFacultyDutyRows(session._id,teacher);
        return rows.filter(row => row.date >= today &&
          !['exchanged_out','transferred_out'].includes(row.assignment) && row.changeSide !== 'outgoing')
          .map(row => ({
            _id:String(row._id), sessionId:String(session._id),
            sessionLabel:[session.season,session.year,session.examType].filter(Boolean).join(' '),
            date:row.date,startTime:row.startTime,endTime:row.endTime,time:row.time,
            room:row.room,course:row.course,intake:row.intake,section:row.section,
            program:row.program,category:row.category,assignment:row.assignment,
            changeSide:row.changeSide,
            conflictsCount:Array.isArray(row.conflicts)?row.conflicts.length:0,
          }));
      }));
      duties.push(...results.flat());
    }
    return res.json({duties});
  } catch(error) {
    console.error('Exam duty dashboard error:',error);
    return res.status(500).json({message:'Could not load your exam duty schedule.'});
  }
};
