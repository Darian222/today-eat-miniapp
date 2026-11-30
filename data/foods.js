/**
 * 旧版示例数据，仅供算法测试和开发验证使用。
 * 用户端菜谱统一来自后台快照，不再加载此文件。营养是示例估算。
 */
const { foodMetadata } = require('./food-metadata.js')
const foods = [
  // ========== 中餐 ==========
  { id: 1, name: '宫保鸡丁', category: '中餐', emoji: '🍗', desc: '鸡肉嫩滑，花生酥脆，麻辣鲜香的经典川菜' },
  { id: 2, name: '红烧肉', category: '中餐', emoji: '🥩', desc: '肥而不腻，入口即化，浓油赤酱的家常美味' },
  { id: 3, name: '糖醋里脊', category: '中餐', emoji: '🍖', desc: '外酥里嫩，酸甜可口，让人食欲大开' },
  { id: 4, name: '麻婆豆腐', category: '中餐', emoji: '🫘', desc: '麻辣鲜香嫩烫酥，下饭神器非它莫属' },
  { id: 5, name: '回锅肉', category: '中餐', emoji: '🥓', desc: '肥瘦相间，豆瓣酱香，四川人家家会做的招牌菜' },
  { id: 6, name: '蛋炒饭', category: '中餐', emoji: '🍚', desc: '粒粒分明，蛋香浓郁，简单却最考验厨艺' },
  { id: 7, name: '饺子', category: '中餐', emoji: '🥟', desc: '皮薄馅大，蘸醋吃最香，中国人的 comfort food' },

  // ========== 西餐 ==========
  { id: 8, name: '黑椒牛排', category: '西餐', emoji: '🥩', desc: '鲜嫩多汁，黑椒提味，仪式感满满的西餐主角' },
  { id: 9, name: '肉酱意面', category: '西餐', emoji: '🍝', desc: '浓郁番茄肉酱裹着劲道意面，碳水爱好者的天堂' },
  { id: 10, name: '披萨', category: '西餐', emoji: '🍕', desc: '拉丝的芝士加上丰富馅料，一口满足感爆棚' },
  { id: 11, name: '汉堡', category: '西餐', emoji: '🍔', desc: '面包松软肉饼多汁，快餐界的王者' },
  { id: 12, name: '凯撒沙拉', category: '西餐', emoji: '🥗', desc: '新鲜蔬菜搭配凯撒酱和面包丁，轻食首选' },
  { id: 13, name: '三明治', category: '西餐', emoji: '🥪', desc: '层层夹心，简单方便又不失美味' },

  // ========== 面食 ==========
  { id: 14, name: '兰州拉面', category: '面食', emoji: '🍜', desc: '一清二白三红四绿五黄，手工拉制的筋道好面' },
  { id: 15, name: '炸酱面', category: '面食', emoji: '🍜', desc: '浓郁的炸酱拌上黄瓜丝，老北京的经典味道' },
  { id: 16, name: '刀削面', category: '面食', emoji: '🍜', desc: '面条中间厚两边薄，削出来的山西传统面食' },
  { id: 17, name: '担担面', category: '面食', emoji: '🍜', desc: '麻辣鲜香，肉末花生碎点缀，一口就上瘾' },
  { id: 18, name: '热干面', category: '面食', emoji: '🍜', desc: '芝麻酱香浓，碱面劲道，武汉人的早餐灵魂' },
  { id: 19, name: '阳春面', category: '面食', emoji: '🍜', desc: '看似朴素的一碗清汤面，鲜香温暖抚慰人心' },

  // ========== 火锅 ==========
  { id: 20, name: '麻辣火锅', category: '火锅', emoji: '🫕', desc: '红油翻滚，麻辣鲜香，涮什么都过瘾' },
  { id: 21, name: '番茄火锅', category: '火锅', emoji: '🍅', desc: '酸甜的番茄锅底，涮菜涮肉都鲜掉眉毛' },
  { id: 22, name: '菌菇火锅', category: '火锅', emoji: '🍄', desc: '各种菌菇熬制的鲜美汤底，养生又美味' },
  { id: 23, name: '串串香', category: '火锅', emoji: '🍢', desc: '竹签串起的好味道，边涮边吃乐趣无穷' },
  { id: 24, name: '涮羊肉', category: '火锅', emoji: '🐑', desc: '薄如纸片的羊肉在铜锅里一涮，蘸麻酱满口香' },
  { id: 25, name: '潮汕牛肉火锅', category: '火锅', emoji: '🐂', desc: '现切鲜牛肉，不同部位不同口感，蘸沙茶酱绝配' },

  // ========== 甜品 ==========
  { id: 26, name: '冰淇淋', category: '甜品', emoji: '🍦', desc: '冰凉甜蜜，口味多样，一年四季都治愈' },
  { id: 27, name: '提拉米苏', category: '甜品', emoji: '🍰', desc: '咖啡与奶油的完美融合，带你品味意式浪漫' },
  { id: 28, name: '杨枝甘露', category: '甜品', emoji: '🥭', desc: '芒果西柚椰奶，清甜解暑的港式经典' },
  { id: 29, name: '芒果布丁', category: '甜品', emoji: '🍮', desc: 'Q弹嫩滑，芒果味浓郁，入口即化的小确幸' },
  { id: 30, name: '双皮奶', category: '甜品', emoji: '🥛', desc: '奶香浓郁，口感细腻嫩滑，广式甜品的代表' },
  { id: 31, name: '巧克力蛋糕', category: '甜品', emoji: '🍫', desc: '浓郁的巧克力，绵密的蛋糕，一口就幸福感爆棚' },

  // ========== 饮料 ==========
  { id: 32, name: '珍珠奶茶', category: '饮料', emoji: '🧋', desc: 'Q弹珍珠遇上香浓奶茶，年轻人的快乐水' },
  { id: 33, name: '冰柠檬茶', category: '饮料', emoji: '🍋', desc: '柠檬的清爽配上茶香，夏天解暑神器' },
  { id: 34, name: '拿铁咖啡', category: '饮料', emoji: '☕', desc: '浓缩咖啡与蒸汽牛奶的完美结合，开启元气一天' },
  { id: 35, name: '抹茶拿铁', category: '饮料', emoji: '🍵', desc: '日式抹茶与牛奶交融，清新治愈系饮品' },
  { id: 36, name: '椰子水', category: '饮料', emoji: '🥥', desc: '天然的电解质饮料，清甜解渴又健康' },
  { id: 37, name: '酸梅汤', category: '饮料', emoji: '🫖', desc: '酸甜可口消暑解腻，传统的中式夏日饮品' },

  // ========== 中餐（续） ==========
  { id: 38, name: '鱼香肉丝', category: '中餐', emoji: '🥩', desc: '酸甜咸辣兼备，没有鱼却有鱼香味的川菜经典' },
  { id: 39, name: '水煮鱼', category: '中餐', emoji: '🐟', desc: '鲜嫩鱼片浸泡在红油中，麻辣过瘾停不下筷子' },
  { id: 40, name: '红烧排骨', category: '中餐', emoji: '🍖', desc: '酱香浓郁肉质酥烂，连骨头都想嘬干净' },
  { id: 41, name: '番茄炒蛋', category: '中餐', emoji: '🍳', desc: '酸甜多汁，国民家常菜，人人会做人人爱吃' },
  { id: 42, name: '干煸四季豆', category: '中餐', emoji: '🫘', desc: '煸得焦香四溢，配上肉末，下饭利器' },
  { id: 43, name: '小炒黄牛肉', category: '中餐', emoji: '🥩', desc: '大火快炒锁住肉汁，鲜辣嫩滑的湘菜代表' },
  { id: 44, name: '白切鸡', category: '中餐', emoji: '🍗', desc: '皮爽肉滑原汁原味，蘸上姜葱酱就是广东味道' },
  { id: 45, name: '酸菜鱼', category: '中餐', emoji: '🐠', desc: '酸菜提鲜鱼片嫩滑，酸辣开胃的川渝名菜' },
  { id: 46, name: '蒜蓉粉丝蒸虾', category: '中餐', emoji: '🦐', desc: '蒜香扑鼻虾肉弹牙，粉丝吸满鲜味精华' },
  { id: 47, name: '辣子鸡', category: '中餐', emoji: '🌶️', desc: '在辣椒堆里找鸡丁的乐趣，越辣越上瘾' },
  { id: 48, name: '东坡肉', category: '中餐', emoji: '🥓', desc: '慢火细炖肥而不腻，苏东坡留下的美食遗产' },

  // ========== 西餐（续） ==========
  { id: 49, name: '奶油蘑菇汤', category: '西餐', emoji: '🥣', desc: '浓郁奶香搭配蘑菇鲜味，暖胃又暖心' },
  { id: 50, name: '烤鸡翅', category: '西餐', emoji: '🍗', desc: '外皮焦脆内里多汁，聚会必备的人气小吃' },
  { id: 51, name: '芝士焗饭', category: '西餐', emoji: '🧀', desc: '拉丝芝士盖住炒饭，烤到金黄的幸福感' },
  { id: 52, name: '炸鱼薯条', category: '西餐', emoji: '🍟', desc: '英式国民美食，酥脆外衣包裹鲜嫩鱼肉' },
  { id: 53, name: '墨西哥卷饼', category: '西餐', emoji: '🌯', desc: '饼皮裹着肉和蔬菜，一口下去层次丰富' },
  { id: 54, name: '烤羊排', category: '西餐', emoji: '🍖', desc: '外焦里嫩孜然飘香，大口吃肉的豪爽体验' },
  { id: 55, name: '蒜香面包', category: '西餐', emoji: '🥖', desc: '酥脆的法棍抹上蒜香黄油，简单却让人上瘾' },
  { id: 56, name: '海鲜意面', category: '西餐', emoji: '🦞', desc: '虾仁鱿鱼配意面，鲜味浓郁的地中海风情' },
  { id: 57, name: '法式洋葱汤', category: '西餐', emoji: '🧅', desc: '焦糖洋葱熬出的浓汤，盖上芝士面包烤至金黄' },
  { id: 58, name: '烤肋眼牛排', category: '西餐', emoji: '🥩', desc: '大理石花纹的肋眼，煎到外焦内嫩五分熟刚好' },
  { id: 59, name: '塔可', category: '西餐', emoji: '🌮', desc: '玉米饼夹着各种馅料，墨西哥街头的灵魂美食' },

  // ========== 面食（续） ==========
  { id: 60, name: '重庆小面', category: '面食', emoji: '🍜', desc: '麻辣鲜香一碗面，重庆人清晨的第一口味道' },
  { id: 61, name: '油泼面', category: '面食', emoji: '🍜', desc: '热油浇在辣椒面上滋啦作响，陕西人的豪迈面食' },
  { id: 62, name: '螺蛳粉', category: '面食', emoji: '🍜', desc: '闻着臭吃着香，让人又爱又恨的柳州特色粉' },
  { id: 63, name: '红烧牛肉面', category: '面食', emoji: '🍜', desc: '大块牛肉配上劲道面条，汤浓肉烂面滑溜' },
  { id: 64, name: '炒河粉', category: '面食', emoji: '🍝', desc: '镬气十足的干炒牛河，广东宵夜的灵魂选手' },
  { id: 65, name: '臊子面', category: '面食', emoji: '🍜', desc: '酸辣薄筋光，岐山面食文化的活招牌' },
  { id: 66, name: '片儿川', category: '面食', emoji: '🍜', desc: '笋片雪菜肉片浇头，杭州人最熟悉的面馆味道' },
  { id: 67, name: '凉面', category: '面食', emoji: '🥗', desc: '冰凉爽口拌上麻酱蒜汁，夏天续命的主食' },
  { id: 68, name: '云吞面', category: '面食', emoji: '🥟', desc: '竹升面配鲜虾云吞，广式面食的优雅代表' },
  { id: 69, name: 'biangbiang面', category: '面食', emoji: '🍜', desc: '一根面又宽又长，名字最难写味道最难忘' },
  { id: 70, name: '过桥米线', category: '面食', emoji: '🍲', desc: '滚烫鸡汤现涮配菜，云南人的浪漫吃法' },

  // ========== 火锅（续） ==========
  { id: 71, name: '椰子鸡火锅', category: '火锅', emoji: '🥥', desc: '清甜椰汁做汤底，鸡肉嫩滑，海南风味的养生火锅' },
  { id: 72, name: '酸汤鱼火锅', category: '火锅', emoji: '🐟', desc: '贵州酸汤打底涮鱼片，酸辣鲜香的独特风味' },
  { id: 73, name: '猪肚鸡火锅', category: '火锅', emoji: '🍲', desc: '猪肚和鸡一起炖，汤白味鲜暖到心底' },
  { id: 74, name: '寿喜烧', category: '火锅', emoji: '🍱', desc: '日式甜酱油汤底，牛肉蘸生蛋液入口即化' },
  { id: 75, name: '韩式部队锅', category: '火锅', emoji: '🫕', desc: '泡菜芝士年糕火腿，韩剧里出镜率最高的锅' },
  { id: 76, name: '花胶鸡火锅', category: '火锅', emoji: '🐔', desc: '花胶炖鸡汤底胶质满满，滋补养颜的温暖选择' },
  { id: 77, name: '牛杂火锅', category: '火锅', emoji: '🐂', desc: '牛肚牛肠牛百叶，卤香四溢越煮越入味' },
  { id: 78, name: '卤味火锅', category: '火锅', emoji: '🥘', desc: '老卤汤底涮什么都香，潮汕人的火锅哲学' },
  { id: 79, name: '糟粕醋火锅', category: '火锅', emoji: '🍲', desc: '海南特色酸辣汤底，涮海鲜涮粉条都是一绝' },
  { id: 80, name: '羊蝎子火锅', category: '火锅', emoji: '🐑', desc: '带肉的羊脊骨炖得酥烂，啃骨头喝汤的北方冬天' },
  { id: 81, name: '砂锅粥底火锅', category: '火锅', emoji: '🫕', desc: '米粥做汤底涮海鲜，最后喝一碗鲜粥收尾' },

  // ========== 甜品（续） ==========
  { id: 82, name: '蛋挞', category: '甜品', emoji: '🥧', desc: '酥脆蛋挞皮包裹嫩滑蛋奶馅，葡式经典的港式演绎' },
  { id: 83, name: '芒果千层', category: '甜品', emoji: '🍰', desc: '层层薄饼夹着奶油和芒果，每一口都是热带风情' },
  { id: 84, name: '红豆沙', category: '甜品', emoji: '🫘', desc: '熬得绵密起沙，加点陈皮就是广式糖水的灵魂' },
  { id: 85, name: '桂花糕', category: '甜品', emoji: '🌸', desc: '晶莹剔透桂花飘香，江南点心的诗意代表' },
  { id: 86, name: '班戟', category: '甜品', emoji: '🥞', desc: '薄皮包裹奶油和水果，港式甜品店的必点款' },
  { id: 87, name: '黑芝麻糊', category: '甜品', emoji: '⚫', desc: '研磨得细腻浓稠，一碗暖胃又乌发' },
  { id: 88, name: '榴莲班戟', category: '甜品', emoji: '🟤', desc: '榴莲控的挚爱，浓郁果肉裹在薄薄饼皮里' },
  { id: 89, name: '草莓大福', category: '甜品', emoji: '🍓', desc: '糯米皮裹着草莓和豆沙，日式和果子的可爱担当' },
  { id: 90, name: '焦糖布蕾', category: '甜品', emoji: '🍮', desc: '勺子敲开脆焦糖壳，下面是丝滑的法式蛋奶布丁' },
  { id: 91, name: '椰汁西米露', category: '甜品', emoji: '🥥', desc: 'Q弹西米配上椰汁，冰镇后是夏日最清爽的甜品' },
  { id: 92, name: '抹茶冰淇淋', category: '甜品', emoji: '🍵', desc: '微苦抹茶和奶香的碰撞，日式风味的冰凉享受' },

  // ========== 饮料（续） ==========
  { id: 93, name: '美式咖啡', category: '饮料', emoji: '☕', desc: '浓缩咖啡加水稀释，简单纯粹的咖啡原味' },
  { id: 94, name: '水果茶', category: '饮料', emoji: '🍹', desc: '新鲜水果泡在茶里，清爽又健康的维C炸弹' },
  { id: 95, name: '杨梅汁', category: '饮料', emoji: '🫐', desc: '酸甜浓郁的杨梅味，江南夏天的味道' },
  { id: 96, name: '红豆奶茶', category: '饮料', emoji: '🧋', desc: '软糯红豆配香浓奶茶，甜而不腻的暖心饮品' },
  { id: 97, name: '西瓜汁', category: '饮料', emoji: '🍉', desc: '鲜榨西瓜汁冰冰凉凉，夏天最直接的解暑方式' },
  { id: 98, name: '桂花乌龙', category: '饮料', emoji: '🌸', desc: '桂花香配乌龙茶韵，清香淡雅的中式下午茶' },
  { id: 99, name: '可可牛奶', category: '饮料', emoji: '🍫', desc: '浓郁可可融入牛奶，甜蜜温暖的冬日饮品' },
  { id: 100, name: '百香果柠檬水', category: '饮料', emoji: '🍋', desc: '百香果的香和柠檬的酸完美融合，清新解渴' }
].map(food => ({ ...food, ...foodMetadata[food.id] }))

/** 所有分类列表 */
const categories = ['全部', '中餐', '西餐', '面食', '火锅', '甜品', '饮料']

/**
 * 根据分类筛选食物
 * @param {string} category - 分类名称，传 '全部' 或空则返回全部
 * @returns {Array} 筛选后的食物数组
 */
function getFoodsByCategory(category) {
  if (!category || category === '全部') {
    return foods
  }
  return foods.filter(item => item.category === category)
}

/**
 * 从指定分类中随机获取一种食物
 * @param {string} category - 分类名称
 * @returns {Object} 随机食物对象
 */
function getRandomFood(category) {
  const list = getFoodsByCategory(category)
  const index = Math.floor(Math.random() * list.length)
  return list[index]
}

module.exports = {
  foods,
  categories,
  getFoodsByCategory,
  getRandomFood
}
