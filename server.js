const express = require('express');
const cors = require('cors');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors({
    origin: 'https://your-frontend-site.com', // ⚠️ ضع هنا رابط موقعك الأمامي
    credentials: true
}));
app.use(express.json());

// ⚠️ بيانات سرية (يجب تخزينها في متغيرات بيئة)
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || 'YOUR_BOT_TOKEN_HERE';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || 'YOUR_CHAT_ID_HERE';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '$2a$10$EXAMPLEHASH'; // ⚠️ استخدم bcrypt لتوليد
const JWT_SECRET = process.env.JWT_SECRET || 'your_jwt_secret_key';

// ⚙️ قاعدة بيانات مؤقتة (في الإنتاج استخدم MongoDB أو MySQL)
let database = {
    usedCodes: new Set(),
    users: {},
    activeCodes: [], // الأكواد النشطة
    generatedCodes: [] // الأكواد المولدة حديثاً
};

// ⚙️ إعدادات العجلة (محمية في Backend)
const WHEEL_SECTIONS = [
    { name: "🎁 5,000", probability: 40, color: "#000000" },
    { name: "🎁 لفة مجانية", probability: 19, color: "#0000FF" },
    { name: "🎁 10,000", probability: 37, color: "#000000" },
    { name: "🎁 25,000", probability: 4, color: "#0000FF" },
    { name: "🎁 150,000", probability: 0, color: "#000000" },
    { name: "🎁 400,000", probability: 0, color: "#0000FF" }
];

// 🎯 توليد أكواد جديدة
function generateNewCode(length = 8) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let code = '';
    for (let i = 0; i < length; i++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
}

// 🆕 دالة توليد 5 أكواد جديدة مع عدد لفات عشوائي
function generateFiveCodes() {
    const newCodes = [];
    const spinOptions = [1, 2, 3]; // يمكن أن تعطي 1، 2، أو 3 لفات
    
    for (let i = 0; i < 5; i++) {
        const spins = spinOptions[Math.floor(Math.random() * spinOptions.length)];
        const code = generateNewCode();
        
        newCodes.push({
            code: code,
            spins: spins,
            createdAt: new Date().toISOString(),
            isActive: true
        });
    }
    
    // حفظ الأكواد في قاعدة البيانات المؤقتة
    database.generatedCodes.push(...newCodes);
    database.activeCodes.push(...newCodes);
    
    return newCodes;
}

// 🎲 دالة اختيار الجائزة بناء على الاحتمالات
function getRandomPrizeIndex() {
    const total = WHEEL_SECTIONS.reduce((sum, section) => sum + section.probability, 0);
    let random = Math.random() * total;
    
    for (let i = 0; i < WHEEL_SECTIONS.length; i++) {
        if (random < WHEEL_SECTIONS[i].probability) {
            return i;
        }
        random -= WHEEL_SECTIONS[i].probability;
    }
    return 0;
}

// 📤 دالة إرسال نتيجة إلى التلغرام
async function sendToTelegram(message) {
    try {
        const response = await axios.post(
            `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
            {
                chat_id: TELEGRAM_CHAT_ID,
                text: message,
                parse_mode: 'Markdown'
            }
        );
        return response.data;
    } catch (error) {
        console.error('Error sending to Telegram:', error.message);
        throw error;
    }
}

// 🔐 التحقق من صلاحيات المسؤول
function authenticateAdmin(password) {
    // في الإنتاج، استخدم مقارنة التجزئة
    return password === 'admin123'; // ⚠️ استبدل هذا بكلمة سر حقيقية
}

// 🎡 نقطة نهاية تدوير العجلة
app.post('/api/spin', async (req, res) => {
    try {
        // التحقق من وجود لفات مجانية (يجب أن يأتي من Frontend)
        const userToken = req.headers.authorization?.replace('Bearer ', '');
        
        if (!userToken) {
            return res.status(401).json({ 
                success: false, 
                message: 'غير مصرح به' 
            });
        }
        
        // تحديد الجائزة
        const prizeIndex = getRandomPrizeIndex();
        const prize = WHEEL_SECTIONS[prizeIndex];
        
        // التحقق إذا كانت الجائزة لفة مجانية
        let freeSpinAdded = false;
        if (prize.name.includes("لفة مجانية")) {
            freeSpinAdded = true;
        }
        
        // إرسال النتيجة إلى التلغرام
        const userIp = req.headers['x-forwarded-for'] || req.connection.remoteAddress;
        const userAgent = req.headers['user-agent'];
        
        const telegramMessage = `
🎯 *تدوير عجلة الفرصة*

🏆 الجائزة: ${prize.name}
📊 الاحتمال: ${prize.probability}%

🌐 معلومات المستخدم:
- IP: ${userIp}
- User Agent: ${userAgent.substring(0, 50)}...
- الوقت: ${new Date().toLocaleString('ar-EG')}
        `;
        
        await sendToTelegram(telegramMessage);
        
        // إرجاع النتيجة
        res.json({
            success: true,
            wheelIndex: prizeIndex,
            prize: prize.name,
            freeSpinAdded: freeSpinAdded,
            message: "تم تسجيل النتيجة بنجاح"
        });
        
    } catch (error) {
        console.error('Error in spin endpoint:', error);
        res.status(500).json({
            success: false,
            error: "حدث خطأ في الخادم"
        });
    }
});

// 🔑 نقطة نهاية التحقق من الكود
app.post('/api/check-code', async (req, res) => {
    try {
        const { code } = req.body;
        
        if (!code) {
            return res.status(400).json({
                success: false,
                message: 'الرجاء إدخال كود'
            });
        }
        
        // البحث في الأكواد النشطة
        const activeCode = database.activeCodes.find(c => 
            c.code === code.toUpperCase() && c.isActive
        );
        
        // البحث في الأكواد المولدة حديثاً
        const generatedCode = database.generatedCodes.find(c => 
            c.code === code.toUpperCase() && c.isActive
        );
        
        const foundCode = activeCode || generatedCode;
        
        if (!foundCode) {
            // إرسال إشعار فشل إلى التلغرام
            await sendToTelegram(`❌ محاولة استخدام كود غير صالح: ${code}`);
            
            return res.json({
                success: false,
                message: '❌ الكود غير صالح أو منتهي الصلاحية!'
            });
        }
        
        // التحقق إذا كان الكود مستخدم سابقاً
        if (database.usedCodes.has(code.toUpperCase())) {
            await sendToTelegram(`⚠️ محاولة استخدام كود مستخدم مسبقاً: ${code}`);
            
            return res.json({
                success: false,
                message: '❌ هذا الكود تم استخدامه مسبقاً!'
            });
        }
        
        // تسجيل الكود كمستخدم
        database.usedCodes.add(code.toUpperCase());
        
        // تعطيل الكود إذا لزم الأمر
        if (foundCode.oneTimeUse) {
            foundCode.isActive = false;
        }
        
        // إرسال إشعار نجاح إلى التلغرام
        await sendToTelegram(`✅ تم تفعيل الكود بنجاح: ${code}\n🎰 عدد اللفات المضافة: ${foundCode.spins}`);
        
        res.json({
            success: true,
            spinsAdded: foundCode.spins,
            message: `✅ تم تفعيل الكود! ${foundCode.spins > 1 ? `🎰 (${foundCode.spins} لفات)` : ''}`
        });
        
    } catch (error) {
        console.error('Error checking code:', error);
        res.status(500).json({
            success: false,
            message: '❌ حدث خطأ في التحقق من الكود'
        });
    }
});

// 🛠️ نقطة نهاية المسؤول - إعادة تعيين الأكواد
app.post('/api/admin/reset-codes', async (req, res) => {
    try {
        const password = req.headers.authorization?.replace('Bearer ', '');
        
        if (!password || !authenticateAdmin(password)) {
            return res.status(401).json({
                success: false,
                message: 'كلمة سر غير صحيحة'
            });
        }
        
        // إعادة تعيين الأكواد المستخدمة
        database.usedCodes.clear();
        
        await sendToTelegram('🔄 تم إعادة تعيين جميع الأكواد المستخدمة من قبل المسؤول');
        
        res.json({
            success: true,
            message: '✅ تم إعادة تعيين جميع الأكواد المستخدمة!'
        });
        
    } catch (error) {
        console.error('Error resetting codes:', error);
        res.status(500).json({
            success: false,
            message: '❌ حدث خطأ في إعادة التعيين'
        });
    }
});

// ➕ نقطة نهاية المسؤول - إضافة لفة مجانية
app.post('/api/admin/add-spin', async (req, res) => {
    try {
        const password = req.headers.authorization?.replace('Bearer ', '');
        
        if (!password || !authenticateAdmin(password)) {
            return res.status(401).json({
                success: false,
                message: 'كلمة سر غير صحيحة'
            });
        }
        
        await sendToTelegram('➕ تمت إضافة لفة مجانية من قبل المسؤول');
        
        res.json({
            success: true,
            message: '✅ تمت إضافة لفة مجانية!'
        });
        
    } catch (error) {
        console.error('Error adding spin:', error);
        res.status(500).json({
            success: false,
            message: '❌ حدث خطأ في إضافة اللفة'
        });
    }
});

// 🔄 نقطة نهاية المسؤول - تغيير الأكواد
app.post('/api/admin/change-codes', async (req, res) => {
    try {
        const password = req.headers.authorization?.replace('Bearer ', '');
        
        if (!password || !authenticateAdmin(password)) {
            return res.status(401).json({
                success: false,
                message: 'كلمة سر غير صحيحة'
            });
        }
        
        // توليد مجموعة جديدة من الأكواد
        database.activeCodes = generateFiveCodes();
        
        await sendToTelegram('🔄 تم تغيير جميع أكواد النظام من قبل المسؤول');
        
        res.json({
            success: true,
            message: `✅ تم تغيير جميع الأكواد بنجاح!\n\nعدد الأكواد الجديدة: ${database.activeCodes.length}`
        });
        
    } catch (error) {
        console.error('Error changing codes:', error);
        res.status(500).json({
            success: false,
            message: '❌ حدث خطأ في تغيير الأكواد'
        });
    }
});

// 🆕 نقطة نهاية المسؤول - توليد 5 أكواد جديدة
app.post('/api/admin/generate-codes', async (req, res) => {
    try {
        const password = req.headers.authorization?.replace('Bearer ', '');
        const { count = 5 } = req.body;
        
        if (!password || !authenticateAdmin(password)) {
            return res.status(401).json({
                success: false,
                message: 'كلمة سر غير صحيحة'
            });
        }
        
        // توليد الأكواد الجديدة
        const newCodes = generateFiveCodes();
        
        // إرسال الأكواد إلى التلغرام للمسؤول
        const codesList = newCodes.map(c => `كود: ${c.code} - لفات: ${c.spins}`).join('\n');
        await sendToTelegram(`🆕 تم توليد ${count} أكواد جديدة:\n\n${codesList}`);
        
        res.json({
            success: true,
            codes: newCodes,
            message: `✅ تم توليد ${newCodes.length} أكواد جديدة`
        });
        
    } catch (error) {
        console.error('Error generating codes:', error);
        res.status(500).json({
            success: false,
            message: '❌ حدث خطأ في توليد الأكواد'
        });
    }
});

// 📊 نقطة نهاية إحصائيات النظام
app.get('/api/admin/stats', async (req, res) => {
    try {
        const password = req.headers.authorization?.replace('Bearer ', '');
        
        if (!password || !authenticateAdmin(password)) {
            return res.status(401).json({
                success: false,
                message: 'كلمة سر غير صحيحة'
            });
        }
        
        res.json({
            success: true,
            stats: {
                totalUsedCodes: database.usedCodes.size,
                activeCodes: database.activeCodes.filter(c => c.isActive).length,
                generatedCodes: database.generatedCodes.length,
                wheelSections: WHEEL_SECTIONS
            }
        });
        
    } catch (error) {
        console.error('Error getting stats:', error);
        res.status(500).json({
            success: false,
            message: '❌ حدث خطأ في جلب الإحصائيات'
        });
    }
});

// 🏁 تشغيل الخادم
app.listen(PORT, () => {
    console.log(`✅ الخادم يعمل على المنفذ ${PORT}`);
    console.log(`🔗 رابط الواجهة الأمامية: https://your-frontend-site.com`);
    console.log(`🤖 بوت التلغرام: ${TELEGRAM_BOT_TOKEN ? '✅ متصل' : '❌ غير متصل'}`);
    
    // توليد بعض الأكواد الأولية عند التشغيل
    const initialCodes = generateFiveCodes();
    console.log(`🎟️ تم توليد ${initialCodes.length} كود بدائي`);
});