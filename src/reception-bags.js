// Keep method IDs stable across versions. Each entry stores ID, pattern, guidance and operator label.
export const bagsMethods=[
 ['product',/size|weigh|laptop|waterproof|litres?|尺寸|内胆|重量/i,'只使用带来源商品事实。标为published_catalog的是官网刊载数据，要说明是标示尺寸或重量。外尺寸不能证明电脑内胆、容量或航司适配。防泼水不等于防水。','商品事实'],
 ['range',/what (?:kind(?:s)?|type(?:s)?|sort) of (?:products?|bags?|items?)|what (?:products?|bags?|items?|else) (?:do |can )?you|what (?:do|can) you (?:make|sell|supply|offer)|your (?:product )?range|有些什么|有哪些产品|你们卖什么|qu[eé] productos|qué vend[eé]|ما هي منتجات|ماذا تبيع/i,'先直接说我们做箱包，列两三个真实方向，如双肩包、托特包、旅行包。给官网图册。结合前文做品牌、上学或通勤等用途，帮客户缩小到两个方向。勿反问卖什么或声称要去查。','直接介绍产品与带看图册'],
 ['launch',/my (?:own )?brand|our (?:own )?brand|(?:build|create|start|launch|new|first).{0,22}brand|private label|first collection|自创品牌|自主品牌|新品牌|mi marca|علامتي التجارية/i,'做自有品牌时先给具体建议，例如首批可从一个主打包型加识别度高的标志开始。通勤可先比较双肩包与托特包，轻便出街可看斜挎包。问使用人群或场景其中一项；不要主动发链接，等客户说清方向/选款后再发对应分类链接。暂不追问数量、预算、地址。','新品牌与首批选款'],
 ['materials',/polyester|nylon|leather|canvas|fabric|\bpu\b|material|真皮|涤纶|帆布|尼龙|面料|材质|cuero|lona|جلد|نايلون/i,'先回应客户关注的手感、外观或重量。仅引用这款有依据的材质。PU 合成革不能说成真皮，尼龙或涤纶名称不能推断耐磨等级、防水或克重。换料费用和可行性需核实。','面料手感与换料'],
 ['school',/school|student|kids|children|campus|书包|学生|儿童|escolar|niños|مدرسة|للأطفال/i,'学生包先结合年龄段和日常携带物筛选。装课本和电脑时分别看内部净尺寸，已给年龄则不再问年龄。不得凭图片保证护脊、安全、减负或适龄。','学生与儿童市场'],
 ['commute',/office|commut|business travel|laptop|notebook computer|工作包|办公|通勤|电脑包|portátil|oficina|حاسوب/i,'通勤选款可以比较双肩背负和托特包取物的便利性。客户带电脑就核对机器宽深厚与内胆净尺寸，不能单凭屏幕英寸或包外部尺寸保证能装下。','通勤与电脑收纳'],
 ['travelBags',/carry.on|cabin|airline|duff(e)?l|weekend|overnight|travel bag|登机|差旅|旅行|equipaje|viaje|السفر/i,'周末短途可看旅行包，需解放双手可看双肩包。登机相关只给官网外尺寸与自重，提醒按具体航司及舱等核对，不能保证符合规定。','旅行与登机场景'],
 ['brandingBags',/logo|embroid|emboss|deboss|print(?:ed|ing)?|patch|woven label|刺绣|压印|丝印|织唛|bordado|شعار/i,'把标志效果说具体，例如醒目的正面标识或低调的小标。看面料和位置再讨论工艺。图稿不是选款，未核准前不承诺印刷或刺绣可行、费用、色差或耐用性。','标志位置与工艺'],
 ['promotional',/corporate gift|promotional|conference|giveaway|swag|trade show|礼赠|礼品|赠品|会务|regalo|هدايا/i,'会务资料可先看易取放的托特包，长期通勤可看双肩包。先问需要装什么或到场日，已明确就不重复。定制面积、包装及送达时间交团队核对。','商务礼赠与会务'],
 ['water',/water[ -]?(?:proof|repellent|resistant)|rain|outdoor|防水|防泼|户外|impermeable|مقاوم للماء/i,'日常小雨和持续暴雨的要求不同。先确认使用环境，说明面料防泼水不证明接缝与拉链防水。未提供测试依据时不写防水级别。','防泼水与户外需求'],
 ['colour',/colou?r(?:s|way)?|pantone|dye|shade|配色|颜色|色卡|定染|colores|ألوان/i,'区分目录展示色、现货颜色和专属定染。若给出色号就直接记录，核对面料和定染门槛。每款标准不等于每色起订要求，不保证颜色完全一致。','配色与定染'],
 ['hardware',/zipper|buckle|puller|strap|handle|stitching|lining|hardware|拉链|五金|肩带|里布|缝线|cremallera|سحّاب/i,'客户担心质量时，结合装载物聚焦拉链、提手受力点、车缝或肩带连接中的一处。缺记录先说待核实，不保证承重、品牌配件或耐久次数。','五金与结构核对'],
 ['freightVolume',/carton|gross weight|packing size|volumetric|dimensional weight|\bcbm\b|箱规|体积重|毛重|装箱|peso bruto|وزن الكرتون/i,'报价运费前分清单包自重、包装后毛重和整箱尺寸。需要实装数量与包装方式才可核算，不能用商品外尺寸或单件自重直接推断装箱体积和运费。','箱规与运费估算'],
 ['fashion',/handbags?|crossbody|sling bag|shoulder bag|tote|women.s bags|ladies bags|斜挎|手提|女包|托特|bolso|حقائب يد/i,'日常轻装可从斜挎包入手，顾客常带文件则比较托特包。围绕携带物推荐适合的品类，有款号时只说有依据的规格，不猜畅销排名或现货。','女包与日常搭配'],
];
