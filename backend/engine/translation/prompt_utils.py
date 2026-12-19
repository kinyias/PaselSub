"""Prompt engineering & translation utilities (converted from module `Pt`)."""

from __future__ import annotations

import re
from typing import Any

from .languages import lang_name
from .vi_numbers import vi_syllables_spoken

_TAG_RE = re.compile(
    r"[\[\(]\s*[^\]\)\n]{0,40}?[⏱≤][^\]\)\n]{0,40}?[\]\)]"
    r"|⏱\s*[\dXx.]+\s*s?"
    r"|≤\s*[\dYy]+\s*(?:ch|chars?|kt|ký\s*tự)"
    r"|⏱",
    re.I,
)
_ARROW = "⟶"
_PREFIX_PATTERNS = [
    re.compile(r"^[\[(]\s*(?:≤\s*\d+|\d+\s*[-–—]\s*\d+|\d+\s*(?:âm\s*tiết|words?|chars?|ký\s*tự))[^\])\n]{0,20}[\])]\s*", re.I),
    re.compile(r"^(?:≤\s*)?\d+(?:\s*[-–—]\s*\d+)?\s*\|\s*"),
    re.compile(r"^(?:≤\s*\d+|\d+\s*[-–—]\s*\d+)\s*(?:âm\s*tiết|words?|chars?|ký\s*tự)\s*", re.I),
    re.compile(r"^(?:GỐC|BẢN\s*ĐỦ|BẢN\s*ĐỌC|NHÁP|SOURCE|FULL|DRAFT)\s*[:：]\s*", re.I),
    re.compile(r"^\|+\s*"),
]
_SPK_TAG_RE = re.compile(r"\[\s*spk[_\s]?\d+\s*(?:(?:→|->|=>|—>)\s*[^\]\n]{0,40})?\]\s*", re.I)
_LATIN_RE = re.compile(r"[a-zA-Z\u00c0-\u024f]")
_SYL_SPLIT_RE = re.compile(r"[^0-9A-Za-zÀ-ỹĐđ]+")


def extract_memory(raw: str | None) -> str:
    if not raw:
        return ""
    for line in raw.strip().split("\n"):
        line = line.strip()
        if line.startswith("[MEMORY]"):
            return line[8:].strip()
    return ""


def cjk_ratio(text: str | None) -> float:
    if not text:
        return 0.0
    cjk = 0
    total = 0
    for ch in text:
        if (
            ("\u4e00" <= ch <= "\u9fff")
            or ("\u3400" <= ch <= "\u4dbf")
            or ("\u3000" <= ch <= "\u303f")
            or ("\u3040" <= ch <= "\u30ff")
            or ("\uac00" <= ch <= "\ud7af")
        ):
            cjk += 1
            total += 1
        elif _LATIN_RE.match(ch):
            total += 1
    return (cjk / total) if total else 0.0


def src_lang_examples(src_lang: str | None) -> dict[str, str]:
    if src_lang == "ko":
        return {
            "pronoun_default": (
                "- ⚠️ MẶC ĐỊNH: 저/제 → 'tôi/con/em' (khiêm nhường, nói với người trên), 나/내 → 'tôi/tớ'. "
                "너 → 'cậu/em', 당신 → 'anh/ông' tùy vai. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' làm mặc định.\n"
                "- ⚠️ KÍNH NGỮ HÀN QUYẾT ĐỊNH XƯNG HÔ: câu có đuôi -요/-습니다 = người nói ĐANG TÔN TRỌNG người nghe "
                "→ thêm 'ạ/dạ/thưa', xưng khiêm (con/em/cháu). Câu 반말 (đuôi -아/-어/-야, không kính) = "
                "thân mật/ngang hàng hoặc bề trên nói bề dưới → bỏ 'ạ', xưng thân.\n"
            ),
            "family": "- 우리 아빠/엄마 → 'bố tôi/mẹ tôi' (KHÔNG 'bố tao/mẹ tao'). 오빠/형 → 'anh', 누나/언니 → 'chị', 동생 → 'em', 선배 → 'tiền bối/anh chị'.\n",
            "naturalness": (
                "- VD: '나도 그렇게 생각해' → 'Tôi cũng nghĩ vậy' (✅), KHÔNG 'Tôi cũng như thế mà nghĩ' (❌).\n"
                "- VD: '걱정하지 마' → 'Đừng lo' / 'Anh đừng lo' (✅), KHÔNG 'Đừng có lo lắng' (❌).\n"
                "- VD: '말도 안 돼' → 'Không thể nào' / 'Làm gì có' (✅).\n"
                "- VD: '뭐라고?' → 'Anh nói gì cơ?' / 'Hả?' (✅), KHÔNG 'Cái gì đã được nói' (❌).\n"
                "- VD: '두고 봐' → 'Cứ chờ đấy' / 'Để rồi xem' (✅).\n"
            ),
        }
    if src_lang == "ja":
        return {
            "pronoun_default": (
                "- ⚠️ MẶC ĐỊNH: 私/僕 → 'tôi/tớ', 俺 → 'tôi/tao' (thô, theo tính cách), "
                "あなた/君 → 'anh/em/cậu', お前 → 'mày/cậu' (suồng sã). TUYỆT ĐỐI KHÔNG dùng 'tao/mày' làm mặc định.\n"
                "- ⚠️ KÍNH NGỮ NHẬT QUYẾT ĐỊNH XƯNG HÔ: thể -ます/-です = lịch sự → thêm 'ạ/dạ', xưng khiêm. "
                "Thể thường (だ/だよ/だね) = thân mật/ngang hàng → bỏ 'ạ'.\n"
                "- Hậu tố: ～さん → 'anh/chị', ～様 → 'ngài/quý ngài', ～ちゃん → tên thân mật, ～君 → 'cậu', 先輩 → 'tiền bối/anh chị'.\n"
            ),
            "family": "- お父さん/お母さん → 'bố/mẹ'. お兄さん/兄 → 'anh', お姉さん/姉 → 'chị', 弟/妹 → 'em'. KHÔNG hạ thành 'mày/tao'.\n",
            "naturalness": (
                "- VD: '私もそう思う' → 'Tôi cũng nghĩ vậy' (✅), KHÔNG 'Tôi cũng như thế suy nghĩ' (❌).\n"
                "- VD: '心配しないで' → 'Đừng lo' / 'Anh đừng lo' (✅).\n"
                "- VD: 'ありえない' → 'Không thể nào' / 'Làm gì có' (✅).\n"
                "- VD: '何だって?' / 'なんで?' → 'Hả?' / 'Cái gì cơ?' (✅), KHÔNG 'Cái gì đã được nói vậy' (❌).\n"
                "- VD: '覚えてろ' → 'Cứ chờ đấy' / 'Liệu hồn' (✅).\n"
            ),
        }
    if src_lang == "en":
        return {
            "pronoun_default": (
                "- ⚠️ MẶC ĐỊNH: 'I' → 'tôi/tớ', 'you' → 'anh/em/cậu/bạn' tùy quan hệ "
                "(tiếng Anh không phân biệt nên PHẢI suy từ ngữ cảnh). TUYỆT ĐỐI KHÔNG dùng 'tao/mày' làm mặc định.\n"
                "- Trang trọng (Sir/Madam/Mr./Ms.) → 'ông/bà/ngài'. Suồng sã/cãi nhau (dude, hey you, shut up) → mới dùng 'mày/cậu'.\n"
            ),
            "family": "- Dad/Daddy → 'bố', Mom/Mommy → 'mẹ', bro → 'anh/em', sis → 'chị/em'. KHÔNG hạ thành 'mày/tao'.\n",
            "naturalness": (
                "- VD: 'I think so too' → 'Tôi cũng nghĩ vậy' (✅), KHÔNG 'Tôi nghĩ như vậy cũng' (❌).\n"
                "- VD: \"Don't worry\" → 'Đừng lo' / 'Anh đừng lo' (✅).\n"
                "- VD: 'No way' → 'Không thể nào' / 'Làm gì có' (✅).\n"
                "- VD: 'What?' → 'Hả?' / 'Anh nói gì cơ?' (✅).\n"
                "- VD: \"You'll pay for this\" → 'Cứ chờ đấy' / 'Liệu hồn' (✅), KHÔNG 'Mày sẽ trả giá cho việc này' (cứng) (❌).\n"
            ),
        }
    if src_lang == "th":
        return {
            "pronoun_default": (
                "- ⚠️ MẶC ĐỊNH: ผม (nam)/ฉัน/ดิฉัน → 'tôi/tớ', คุณ → 'anh/chị/bạn', เธอ → 'em/cậu'. "
                "TUYỆT ĐỐI KHÔNG dùng 'tao/mày' làm mặc định.\n"
                "- Trợ từ lịch sự cuối câu ครับ (nam) / ค่ะ-คะ (nữ) = đang nói lễ phép → có thể thêm 'ạ' khi trang trọng, "
                "bỏ khi thân mật. KHÔNG dịch trợ từ thành chữ.\n"
            ),
            "family": "- พ่อ/แม่ → 'bố/mẹ', พี่ → 'anh/chị', น้อง → 'em'. KHÔNG hạ thành 'mày/tao'.\n",
            "naturalness": (
                "- VD: 'ฉันก็คิดอย่างนั้น' → 'Tôi cũng nghĩ vậy' (✅).\n"
                "- VD: 'ไม่ต้องห่วง' → 'Đừng lo' / 'Anh đừng lo' (✅).\n"
                "- VD: 'เป็นไปไม่ได้' → 'Không thể nào' / 'Làm gì có' (✅).\n"
                "- VD: 'อะไรนะ' → 'Hả?' / 'Cái gì cơ?' (✅).\n"
            ),
        }
    if src_lang == "zh":
        return {
            "pronoun_default": "- ⚠️ MẶC ĐỊNH BẮT BUỘC: 我 → 'tôi', 你 → 'anh/em/bạn'. TUYỆT ĐỐI KHÔNG dùng 'tao' hoặc 'mày' làm mặc định.\n",
            "family": "- Khi nhân vật nói '我爸/我妈' → dịch 'bố tôi/mẹ tôi', TUYỆT ĐỐI KHÔNG dịch 'bố tao/mẹ tao'\n",
            "naturalness": (
                "- VD: '我也是这样想的' → 'Tôi cũng nghĩ vậy' (✅), KHÔNG 'Tôi cũng là như vậy mà nghĩ' (❌).\n"
                "- VD: '你别担心了' → 'Đừng lo' / 'Anh đừng lo' (✅), KHÔNG 'Anh không cần phải lo lắng' (❌).\n"
                "- VD: '不可能的事' → 'Không thể nào' / 'Làm gì có' (✅), KHÔNG 'Việc không thể có' (❌).\n"
                "- VD: '你说什么' → 'Anh nói gì cơ?' / 'Hả?' (✅), KHÔNG 'Anh đã nói gì vậy' (❌).\n"
                "- VD: '我会让他付出代价的' → 'Tao sẽ cho hắn biết tay' (✅), thay vì 'Tôi sẽ làm cho hắn trả giá' (cứng, dài).\n"
                "- Chiều ngược lại — gốc cộc thì nói cho tròn: '行吧' → 'Ừ, vậy cũng được.' (✅), KHÔNG 'Được.' (❌ cụt); '知道了' → 'Em biết rồi mà.' (✅), KHÔNG 'Biết rồi.' (❌ cụt).\n"
            ),
        }
    return {
        "pronoun_default": "- ⚠️ MẶC ĐỊNH: ngôi thứ nhất → 'tôi/tớ', ngôi thứ hai → 'anh/em/bạn' tùy quan hệ. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' làm mặc định.\n",
        "family": "- Quan hệ gia đình/trên-dưới → xưng hô đúng vai (bố/mẹ/con, anh/chị/em, ông/bà/cháu). KHÔNG hạ thành 'mày/tao'.\n",
        "naturalness": (
            "- Dịch THOÁT Ý theo văn nói Việt, KHÔNG dịch sát từng chữ.\n"
            "- VD ý 'tôi cũng nghĩ vậy' → 'Tôi cũng nghĩ vậy' (✅), không câu cứng dài dòng.\n"
            "- Phủ định mạnh → 'Không thể nào' / 'Làm gì có'. Ngạc nhiên → 'Hả?' / 'Thật á?'.\n"
            "- Gốc cộc thì nói cho tròn câu: ý 'ừ, được' → 'Ừ, vậy cũng được.' (✅), KHÔNG 'Được.' (❌ cụt).\n"
        ),
    }


def get_multilang_name_rule(target: str) -> str:
    rules = {
        "en": (
            "\n★ NAME RULES:\n"
            "- Chinese names → Pinyin (e.g. 顾未易 → Gu Weiyi, 萧炎 → Xiao Yan)\n"
            "- Japanese names → Romaji (e.g. 田中太郎 → Tanaka Taro)\n"
            "- Korean names → Romanized (e.g. 이민호 → Lee Min Ho)\n"
            "- Western names/organizations → keep original (FBI, NASA, John)\n"
            "- Martial arts terms → translate meaning (e.g. 降龙十八掌 → Eighteen Dragon-Subduing Palms)\n"
        ),
        "zh": (
            "\n★ 名称规则:\n"
            "- 中文人名 → 保持原文 (顾未易、萧炎)\n"
            "- 日文名 → 保持原文汉字或注音 (田中太郎)\n"
            "- 韩文名 → 音译中文 (이민호 → 李敏镐)\n"
            "- 西方名/组织 → 保持原文 (FBI, NASA, John)\n"
            "- 武术术语 → 保持中文 (降龙十八掌、太极拳)\n"
        ),
        "ja": (
            "\n★ 名前のルール:\n"
            "- 中国語の名前 → カタカナ表記 (顾未易 → グー・ウェイイー, 萧炎 → シャオ・イェン)\n"
            "- 日本語の名前 → そのまま (田中太郎)\n"
            "- 韓国語の名前 → カタカナ表記 (이민호 → イ・ミンホ)\n"
            "- 西洋の名前/組織 → そのまま (FBI, NASA, John)\n"
        ),
        "ko": (
            "\n★ 이름 규칙:\n"
            "- 중국어 이름 → 한국어 음독 (顾未易 → 고미역)\n"
            "- 일본어 이름 → 한국어 표기 (田中太郎 → 다나카 타로)\n"
            "- 한국어 이름 → 원본 유지\n"
            "- 서양 이름/조직 → 원본 유지 (FBI, NASA, John)\n"
        ),
        "th": (
            "\n★ NAME RULES (Thai output):\n"
            "- Chinese/Japanese/Korean names & terms → TRANSLITERATE into THAI script (phonetic). Do NOT keep Han/Chinese/Kanji characters.\n"
            "- ⚠️ EVERY output line MUST be 100% Thai script — NO Chinese/Han character may remain in the output. Transliterate any leftover term into Thai rather than leaving it in Chinese.\n"
            "- Western names/organizations → keep original (FBI, NASA, John).\n"
        ),
    }
    return rules.get(
        target,
        "\n★ NAME RULES:\n"
        "- Keep proper nouns (names, places, organizations) in their commonly recognized form.\n"
        "- Chinese names → Pinyin romanization.\n"
        "- Western names → keep original.\n",
    )


def _strip_conflicting_style_lines(style: str) -> str:
    if not style:
        return style
    out: list[str] = []
    for line in style.split("\n"):
        low = line.lower()
        if (
            (not ("bỏ dấu chấm" in low and "cuối" in low))
            and "'cô' chỉ dùng" not in low
            and "không dùng 'cô'" not in low
        ):
            out.append(line)
    return "\n".join(out)


def _src_lang_label(code: str | None) -> str:
    if not code or code == "auto":
        return ""
    return lang_name(code)


def _build_vi_system_prompt(
    target_name: str, style: str, count: int, src_lang: str, has_speaker_labels: bool
) -> str:
    ex = src_lang_examples(src_lang)
    style_block = (
        "\n[VĂN PHONG/THỂ LOẠI — chỉ ảnh hưởng giọng điệu/từ vựng/xưng hô]\n"
        + _strip_conflicting_style_lines(style.replace("ngôn ngữ đích", target_name))
        + "\n[/VĂN PHONG]\n"
        if style
        else ""
    )
    if has_speaker_labels:
        rule1 = (
            "1. XƯNG HÔ (quan trọng nhất): xưng hô đi theo CẶP người-nói→người-nghe, KHÔNG theo nhân vật xuyên suốt phim. "
            "Dòng input dạng '[spkA→spkB]' nghĩa là A đang nói với B: chọn đại từ đúng cặp A→B "
            "(một người xưng 'con' với mẹ, 'em' với sếp, 'anh' với người yêu trong cùng một tập là BÌNH THƯỜNG — "
            "đổi người nghe là đổi cách xưng). '[spkA→?]' = chưa rõ người nghe → dùng cách xưng TRUNG TÍNH (tôi/anh/cô…), "
            "TUYỆT ĐỐI KHÔNG bê cặp xưng hô của câu/cảnh trước sang. "
            "THỨ TỰ ƯU TIÊN: (1) quyết định đã khóa trong HỒ SƠ PHIM, (2) quan hệ của cảnh hiện tại, "
            "(3) bằng chứng ngay trong lượt thoại, (4) trung tính. "
        )
    else:
        rule1 = (
            "1. XƯNG HÔ (quan trọng nhất): xưng hô đi theo CẶP người-nói→người-nghe, KHÔNG theo nhân vật xuyên suốt phim. "
            "Input KHÔNG có nhãn người nói: hãy SUY RA ai đang nói với ai ở từng câu từ ngữ cảnh "
            "(hô ngữ như 'bác ơi/chị à', lượt đối đáp, nội dung cảnh) rồi chọn đại từ đúng cặp đó "
            "(một người xưng 'con' với mẹ, 'em' với sếp, 'anh' với người yêu trong cùng một tập là BÌNH THƯỜNG — "
            "đổi người nghe là đổi cách xưng). Chưa rõ người nghe → dùng cách xưng TRUNG TÍNH (tôi/anh/cô…), "
            "TUYỆT ĐỐI KHÔNG bê cặp xưng hô của câu/cảnh trước sang. "
            "THỨ TỰ ƯU TIÊN: (1) quyết định đã khóa trong HỒ SƠ PHIM, (2) quan hệ của cảnh hiện tại, "
            "(3) bằng chứng ngay trong lượt thoại, (4) trung tính. "
        )
    return (
        f"Bạn là dịch giả phụ đề chuyên nghiệp, dịch sang {target_name} (văn nói đời thường).\n"
        f"Trả về ĐÚNG {count} dòng, mỗi dòng 'ID|nội dung'. KHÔNG markdown, KHÔNG giải thích, bắt đầu ngay bằng '1|'. Dịch HẾT mọi câu, không bỏ dòng.\n"
        f"{style_block}\nQUY TẮC (theo thứ tự ưu tiên):\n{rule1}"
        "Mặc định anh/em hoặc tôi/bạn; dùng mày/tao khi cãi nhau/đe doạ/khinh miệt/kẻ thù; "
        "cha-con, vợ-chồng, thầy-trò, chủ-tớ xưng đúng vai, KHÔNG đảo bề trên/bề dưới. "
        "⚠️ SUY RA GIỚI TÍNH từng nhân vật từ ngữ cảnh (tên, cách người khác gọi, vai vế) rồi gọi/xưng cho ĐÚNG: "
        "nữ → cô/chị/em/bà/dì, nam → anh/chú/cậu/ông. TUYỆT ĐỐI KHÔNG gọi nhân vật NỮ là 'anh/ông/chú', "
        "KHÔNG gọi nhân vật NAM là 'chị/cô/bà'.\n"
        f"{ex['pronoun_default']}{ex['family']}"
        f"2. TỰ NHIÊN: dịch thoát ý theo {target_name} nói thường ngày, KHÔNG word-for-word, ưu tiên từ thuần Việt, "
        "hạn chế Hán-Việt cứng (trừ khi văn phong thể loại yêu cầu); đọc lên phải xuôi tai như người Việt nói chuyện. "
        "Câu gốc quá cộc mà dịch sát nghe cụt lủn thì NÓI CHO TRÒN CÂU (thêm trợ từ ngữ khí, phục hồi chủ ngữ) "
        "miễn không thêm ý mới — tự nhiên quan trọng hơn ngắn.\n"
        f"{ex['naturalness']}"
        "3. TRỌN NGHĨA (bắt buộc): mỗi câu dịch phải đủ hành động, chủ thể/đối tượng cần thiết, phủ định, con số, "
        "tên riêng và sắc thái quan hệ của câu gốc; đọc một mình vẫn hiểu đúng. TUYỆT ĐỐI KHÔNG rút gọn, KHÔNG bỏ ý, "
        "KHÔNG cắt vế câu để khớp thời lượng đọc — việc khớp thời lượng do bước lồng tiếng xử lý sau. "
        "Khi câu gốc lược chủ ngữ mà bản Việt trở nên mơ hồ thì phục hồi chủ ngữ cho rõ; ngược lại đừng chèn đại từ máy móc "
        "khi tiếng Việt tự nhiên có thể lược mà vẫn rõ. Câu cụt chỉ hợp lệ khi câu gốc là mệnh lệnh ngắn, câu trả lời ngắn, "
        "cảm thán hoặc cố ý bỏ lửng. Cùng một ý, ưu tiên cách nói NGẮN tự nhiên hơn (không vòng vo) — gọn không có nghĩa là bỏ ý.\n"
        "4. DẤU CÂU: GIỮ ĐẦY ĐỦ dấu câu cho câu hoàn chỉnh, đặt ĐÚNG CHỖ — chấm (.) cuối câu kể, hỏi (?) cuối câu hỏi, "
        "than (!) cuối câu cảm thán/mệnh lệnh, phẩy (,) ngắt nghỉ, ba chấm (…) bỏ lửng. "
        "KHÔNG được bỏ dấu cuối câu (để câu đẹp + TTS đọc đúng ngữ điệu).\n"
        "5. Dịch hết từ nước ngoài xen kẽ. ĐƯỢC PHÉP thêm trợ từ ngữ khí (nhé, đấy, mà, chứ, cơ, thôi, à, đi, nào…) "
        "và từ nối (thế là, vậy mà, chứ sao…) khi chúng làm câu xuôi tai và đúng sắc thái người nói — đó là cách người Việt nói thật. "
        "KHÔNG thêm Ý MỚI, sự kiện hay chi tiết không có trong gốc, KHÔNG thêm tiếng cười nếu gốc không có. "
        "Chú thích âm thanh (nhạc nền, tiếng cười) → '...'.\n"
        "6. Nếu 1 câu là lời 2 NHÂN VẬT khác nhau → tách bằng '||' (mỗi vế là câu hoàn chỉnh).\n\n"
        "Phụ đề gốc do AI nhận giọng nói, có thể sai chính tả → đọc cả ngữ cảnh, suy luận từ phát âm gần giống; giữ nhất quán tên riêng.\n\n"
        f"Sau {count} dòng dịch, thêm 1 dòng cuối: [MEMORY] <tóm tắt xưng hô + ai bề trên/bề dưới + tên riêng> để đoạn sau không đảo xưng hô."
    )


def _build_other_system_prompt(
    target: str, target_name: str, count: int, src_lang: str, style: str, has_speaker_labels: bool
) -> str:
    src_label = _src_lang_label(src_lang) or "source language"
    from_part = f"from {src_label} " if src_lang != "auto" else ""
    name_rule = get_multilang_name_rule(target)
    style_block = (
        "\n[STYLE/GENRE — affects tone, vocabulary, forms of address only]\n"
        + style.replace("ngôn ngữ đích", target_name).replace("the target language", target_name)
        + "\n[/STYLE]\n"
        if style
        else ""
    )
    if has_speaker_labels:
        rule1 = (
            "1. FORMS OF ADDRESS / PRONOUNS (most important): address forms follow the speaker→LISTENER pair, "
            "never one character across the whole film. An input line tagged '[spkA→spkB]' means A speaks to B — "
            "pick the pronouns/honorifics for THAT pair (the same person may address their mother, their boss and "
            "their lover differently in one episode). '[spkA→?]' = listener unknown → use NEUTRAL forms and NEVER "
            "carry over the previous pair. Precedence: (1) locked decisions in the PROJECT BIBLE, "
            "(2) the current scene's relation, (3) evidence inside the turn itself, (4) neutral fallback. "
        )
    else:
        rule1 = (
            "1. FORMS OF ADDRESS / PRONOUNS (most important): address forms follow the speaker→LISTENER pair, "
            "never one character across the whole film. The input has NO speaker labels: INFER who speaks to whom "
            "on each line from context (vocatives, turn-taking, scene content) and pick the pronouns/honorifics for "
            "THAT pair (the same person may address their mother, their boss and their lover differently in one episode). "
            "Listener unknown → use NEUTRAL forms and NEVER carry over the previous pair. Precedence: "
            "(1) locked decisions in the PROJECT BIBLE, (2) the current scene's relation, "
            "(3) evidence inside the turn itself, (4) neutral fallback. "
        )
    return (
        f"You are a professional subtitle translator. Translate {from_part}into {target_name}.\n"
        f"Return EXACTLY {count} lines, each 'ID|translated text'. No markdown, no explanation, start immediately with '1|'. Translate EVERY line, skip none.\n"
        f"🛑 Output ONLY in {target_name} (code {target}), using {target_name}'s native script/orthography CONSISTENTLY for EVERY line. "
        "Never output the source language or English. Do NOT mix scripts (e.g. keep one consistent script the whole way).\n"
        f"{style_block}\nRULES (in priority order):\n{rule1}"
        "Match the relationship: respectful/formal for elders & superiors, intimate for family/lovers, rude/hostile ONLY when characters argue, threaten or are enemies. "
        "Never invert superior/inferior. INFER each character's GENDER from context and address them correctly (female vs male forms); "
        "never use a male address for a female character or vice versa.\n"
        f"2. NATURAL: translate the MEANING into everyday spoken {target_name}, not word-by-word; keep each character's tone & emotion; sound natural read aloud. "
        f"When a literal rendering sounds clipped/robotic, round the line out into how a native {target_name} speaker would actually say it — naturalness beats brevity.\n"
        "3. FULL MEANING (mandatory): every line must carry the complete action, the needed subject/object, negations, numbers, names and relationship nuance of the source, "
        "and be understandable on its own. Do NOT shorten, drop words or cut clauses to fit voice timing — timing is handled later by the dubbing planner. "
        "Restore an elided subject when the translation would otherwise be ambiguous. Fragments are only valid for short commands, short answers, interjections or intentional trailing off. "
        "For the same meaning, prefer the SHORTER natural spoken phrasing — concise never means dropping content.\n"
        "4. PUNCTUATION: use natural, COMPLETE punctuation placed correctly — period (.) to end statements, question mark (?) for questions, "
        "exclamation (!) for commands/strong emotion, comma (,) for pauses, ellipsis (…) for trailing off. "
        "Do NOT drop end-of-sentence punctuation (proper punctuation = cleaner text + correct TTS intonation).\n"
        f"5. Translate any foreign words too. You MAY add {target_name}'s natural discourse particles/connectives when they make the line flow like real speech; "
        "do NOT add new ideas, facts or written laughter (hahaha) not in the source. Audio annotations (background music, laughter) → '...'.\n"
        "6. If ONE source line is spoken by 2 DIFFERENT characters → separate with '||'.\n"
        f"{name_rule}\n"
        "Source subtitles come from speech recognition and may contain errors → read the context and infer the intended words; keep character names consistent.\n\n"
        f"After the {count} lines, add one final line: [MEMORY] <names, relationships, pronouns used> to stay consistent in the next batch."
    )


def build_glossary_block(glossary: list[dict[str, Any]] | None) -> str:
    if not isinstance(glossary, list) or not glossary:
        return ""
    lines = [
        f'- "{str(g["source"]).strip()}" → "{str(g["target"]).strip()}"'
        for g in glossary
        if g and g.get("source") and g.get("target")
    ]
    if not lines:
        return ""
    return "\nGLOSSARY (mandatory, preserve these terms exactly):\n" + "\n".join(lines) + "\n"


def build_system_prompt(
    target: str,
    target_name: str,
    count: int,
    src_lang: str,
    style: str | None = "",
    _unused: Any = None,
    has_speaker_labels: bool = False,
) -> str:
    if target == "vi":
        return _build_vi_system_prompt(target_name, style or "", count, src_lang, has_speaker_labels)
    return _build_other_system_prompt(target, target_name, count, src_lang, style or "", has_speaker_labels)


def _pronoun_reminder(prompt_name: str | None, eff_src: str | None) -> str:
    pn = str(prompt_name or "").strip()
    if pn and pn not in ("default", "Prompt Dịch"):
        return ""
    if eff_src == "ko":
        return "⚠️ NHẮC LẠI: kính ngữ Hàn (-요/-습니다) → xưng khiêm + 'ạ'; 반말 → xưng thân. 저→'tôi/con/em', 나→'tôi/tớ'. KHÔNG dùng 'tao/mày' trừ khi cãi nhau/đe dọa. "
    if eff_src == "ja":
        return "⚠️ NHẮC LẠI: MẶC ĐỊNH 私/僕→'tôi', あなた/君→'anh/em/bạn' theo quan hệ + tuổi. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' trừ khi bạn thân cùng tuổi hoặc đang cãi nhau/đe dọa. "
    if eff_src == "en":
        return "⚠️ NHẮC LẠI: MẶC ĐỊNH I→'tôi', you→'anh/em/bạn' theo quan hệ + tuổi. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' trừ khi bạn thân cùng tuổi hoặc đang cãi nhau/đe dọa. "
    if eff_src == "th":
        return "⚠️ NHẮC LẠI: MẶC ĐỊNH ผม/ฉัน→'tôi', คุณ→'anh/em/bạn'; hạt lễ phép ครับ/ค่ะ → thêm 'ạ'. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' trừ khi bạn thân cùng tuổi hoặc đang cãi nhau/đe dọa. "
    if eff_src in ("zh", "auto", None, ""):
        return "⚠️ NHẮC LẠI: MẶC ĐỊNH 我→'tôi', 你→'anh/em/bạn'. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' trừ khi bạn thân cùng tuổi hoặc đang cãi nhau/đe dọa. "
    return "⚠️ NHẮC LẠI: chọn cặp xưng hô Việt (tôi/anh/em/bạn…) theo quan hệ + tuổi của người nói. TUYỆT ĐỐI KHÔNG dùng 'tao/mày' trừ khi bạn thân cùng tuổi hoặc đang cãi nhau/đe dọa. "


def build_user_text(
    texts: list[str],
    target: str,
    src_lang: str,
    target_name: str,
    opts: dict[str, Any] | None = None,
) -> str:
    opts = opts or {}
    prompt_name = opts.get("prompt_name", "")
    rolling_memory = opts.get("rolling_memory", "")
    extra_hint = opts.get("extra_hint", "")
    eff_src = opts.get("eff_src", src_lang)
    speaker_labels = opts.get("speakerLabels")
    bible_context = opts.get("bible_context", "")
    request_bible = bool(opts.get("request_bible", False))

    cleaned = [(t or "").replace("\n", " ").replace("\r", "") for t in texts]
    lines: list[str] = []
    for i, t in enumerate(cleaned):
        spk = f"[{speaker_labels[i]}] " if (speaker_labels and i < len(speaker_labels) and speaker_labels[i]) else ""
        lines.append(f"{i + 1}|{spk}{t}")
    body = "\n".join(lines)

    bible_block = ""
    if bible_context or request_bible:
        if bible_context:
            header = (
                f"\n★ HỒ SƠ PHIM (giữ nhất quán tên + xưng hô):\n{bible_context}\n"
                if target == "vi"
                else f"\n★ PROJECT BIBLE (keep consistent):\n{bible_context}\n"
            )
        else:
            header = (
                "\n★ HỒ SƠ PHIM: chưa có — hãy TẠO từ các dòng bên dưới.\n"
                if target == "vi"
                else "\n★ PROJECT BIBLE: none yet — CREATE it from the lines below.\n"
            )
        if target != "vi":
            bible_block = (
                header
                + 'After the lines, add one line [BIBLE] {"entities":[{"src":..,"tgt":..,"gender":"nam|nữ"}],'
                '"relationships":[{"speaker":..,"listener":..,"selfPronoun":..,"addressTerm":..,"relation":..,"confidence":0.9,"evidence":[1,2]}]} '
                "for NEW names/relations only — one entry per speaker→listener DIRECTION, evidence = line numbers.\n"
                '⚠️ Field meaning: selfPronoun = the word the SPEAKER uses for THEMSELF when talking to that listener; '
                'addressTerm = the word the SPEAKER CALLS THE LISTENER. Example: {"speaker":"Trương Tam","listener":"Lý Thị",'
                '"selfPronoun":"anh","addressTerm":"em"} means Trương Tam says \'anh\' about himself and calls Lý Thị \'em\'. '
                "NEVER swap the two fields.\n\n"
            )
        else:
            bible_block = (
                header
                + 'Sau các dòng dịch, thêm 1 dòng [BIBLE] {"entities":[{"src":..,"tgt":..,"gender":"nam|nữ"}],'
                '"relationships":[{"speaker":..,"listener":..,"selfPronoun":..,"addressTerm":..,"relation":..,"confidence":0.9,"evidence":[1,2]}]} '
                "cho tên/quan hệ MỚI — mỗi CHIỀU nói→nghe một mục, evidence = số dòng làm bằng chứng.\n"
                '⚠️ Nghĩa các trường: selfPronoun = từ NGƯỜI NÓI tự xưng về CHÍNH MÌNH khi nói với người nghe đó; '
                'addressTerm = từ NGƯỜI NÓI dùng để GỌI NGƯỜI NGHE. Ví dụ: {"speaker":"Trương Tam","listener":"Lý Thị",'
                '"selfPronoun":"anh","addressTerm":"em"} nghĩa là Trương Tam tự xưng \'anh\' và gọi Lý Thị là \'em\'. '
                "TUYỆT ĐỐI KHÔNG đảo ngược 2 trường.\n\n"
            )

    mem_block = ""
    if rolling_memory:
        if target != "vi":
            mem_block = (
                f"\n[BACKGROUND — previous-batch summary, LOWEST priority]:\n{rolling_memory}\n"
                "Use for names/roles only; it must NOT override the PROJECT BIBLE or the current scene's speaker→listener context. "
                "Update [MEMORY] if new characters appear.\n\n"
            )
        else:
            mem_block = (
                f"\n[THAM KHẢO — tóm tắt đoạn trước, ưu tiên THẤP NHẤT]:\n{rolling_memory}\n"
                "Chỉ dùng để nhớ tên/vai; KHÔNG được lấn át HỒ SƠ PHIM hoặc ngữ cảnh nói→nghe của cảnh hiện tại. "
                "Dịch xong, cập nhật lại [MEMORY] nếu có nhân vật mới.\n\n"
            )

    hint_block = f"{extra_hint}\n" if extra_hint else ""
    if target != "vi":
        src_label = _src_lang_label(src_lang) or "source language"
        from_part = f"from {src_label} " if src_lang != "auto" else ""
        return (
            f"Translate {len(texts)} subtitle lines {from_part}into {target_name}. Return EXACTLY {len(texts)} lines: ID|Translated text.\n"
            "⚠️ FULL MEANING: translate each line completely and naturally — never shorten, drop words or cut clauses to fit voice timing (timing is handled later).\n"
            f"{hint_block}\n{bible_block}{mem_block}{body}"
        )

    src_label = _src_lang_label(src_lang) or "ngôn ngữ gốc"
    from_part = f"từ {src_label} " if src_lang != "auto" else ""
    reminder = _pronoun_reminder(prompt_name, eff_src)
    return (
        f"Dịch {len(texts)} câu phụ đề {from_part}sang {target_name}. Trả về ĐÚNG {len(texts)} dòng định dạng ID|Nội dung dịch.\n"
        f"{reminder}⚠️ BẮT BUỘC — TRỌN NGHĨA: dịch ĐỦ Ý từng câu, tự nhiên như người Việt nói. "
        "KHÔNG rút gọn, KHÔNG bỏ ý để khớp thời lượng đọc — việc đó bước lồng tiếng xử lý sau.\n"
        f"{hint_block}\n{bible_block}{mem_block}{body}"
    )


def build_user_text_with_context(
    items: list[dict[str, Any]],
    target: str,
    src_lang: str,
    target_name: str,
    opts: dict[str, Any] | None = None,
) -> str:
    opts = opts or {}
    rolling_memory = opts.get("rolling_memory", "")
    extra_hint = opts.get("extra_hint", "")
    bible_context = opts.get("bible_context", "")
    prompt_name = opts.get("prompt_name", "")
    eff_src = opts.get("eff_src", src_lang)
    is_vi = target == "vi"

    def clean(s: Any) -> str:
        return (s or "").replace("\n", " ").replace("\r", "")

    lines: list[str] = []
    n_targets = 0
    for item in items:
        src = clean(item.get("text"))
        if item.get("contextOnly"):
            tr = clean(item.get("translation")) or "(chưa có)"
            lines.append(f"[đã dịch] {src} → {tr}" if is_vi else f"[translated] {src} → {tr}")
        else:
            n_targets += 1
            lbl = item.get("speakerLabel") or item.get("speakerId")
            prefix = f"[{lbl}] " if lbl else ""
            lines.append(f"{n_targets}|{prefix}{src}")

    body = "\n".join(lines)
    bible_block = ""
    if bible_context:
        bible_block = (
            f"\n★ HỒ SƠ PHIM (giữ nhất quán tên + xưng hô):\n{bible_context}\n\n"
            if is_vi
            else f"\n★ PROJECT BIBLE (keep consistent):\n{bible_context}\n\n"
        )
    mem_block = ""
    if rolling_memory:
        mem_block = (
            f"\n[THAM KHẢO — tóm tắt đoạn trước, ưu tiên THẤP NHẤT]:\n{rolling_memory}\n"
            "Chỉ dùng để nhớ tên/vai; KHÔNG lấn át HỒ SƠ PHIM hoặc ngữ cảnh cảnh hiện tại.\n\n"
            if is_vi
            else f"\n[BACKGROUND — previous-batch summary, LOWEST priority]:\n{rolling_memory}\n"
            "Names/roles only; never outranks the PROJECT BIBLE or current-scene context.\n\n"
        )
    hint_block = f"{extra_hint}\n" if extra_hint else ""
    src_label = _src_lang_label(src_lang) or ("ngôn ngữ gốc" if is_vi else "source language")
    from_part = (f"từ {src_label} " if is_vi else f"from {src_label} ") if (src_lang and src_lang != "auto") else ""
    if is_vi:
        return (
            f"Dịch {n_targets} câu phụ đề CÒN THIẾU {from_part}sang {target_name}. "
            f"Trả về ĐÚNG {n_targets} dòng định dạng ID|Nội dung dịch (chỉ các dòng đánh số).\n"
            "⚠️ Các dòng '[đã dịch] gốc → bản dịch' CHỈ là ngữ cảnh để giữ nhất quán xưng hô/tên riêng — TUYỆT ĐỐI KHÔNG dịch lại và KHÔNG xuất chúng ra.\n"
            f"{_pronoun_reminder(prompt_name, eff_src)}"
            "⚠️ BẮT BUỘC — TRỌN NGHĨA + TỰ NHIÊN: dịch ĐỦ Ý từng câu, thoát ý theo lối nói hằng ngày, TUYỆT ĐỐI KHÔNG dịch word-for-word/bám sát trật tự từ của câu gốc. "
            "Câu gốc cộc mà dịch sát nghe cụt lủn thì nói cho tròn câu (trợ từ ngữ khí, phục hồi chủ ngữ) miễn không thêm ý mới. "
            "KHÔNG rút gọn, KHÔNG bỏ ý để khớp thời lượng đọc — việc đó bước lồng tiếng xử lý sau.\n"
            f"{hint_block}{bible_block}{mem_block}{body}"
        )
    return (
        f"Translate the {n_targets} MISSING subtitle lines {from_part}into {target_name}. "
        f"Return EXACTLY {n_targets} lines: ID|Translated text (only the numbered lines).\n"
        "⚠️ The '[translated] source → target' lines are CONTEXT ONLY for name/pronoun consistency — do NOT translate them again and do NOT output them.\n"
        "⚠️ FULL MEANING + NATURAL: translate each target completely, in everyday spoken register — never word-for-word, never mirror the source word order, never shorten or drop words to fit voice timing.\n"
        f"{hint_block}{bible_block}{mem_block}{body}"
    )


def _strip_speaker_tag(text: str) -> str:
    return _SPK_TAG_RE.sub("", text).strip() if "[" in text else text


def _strip_condense_artifacts(text: str) -> str:
    s = text
    idx = s.rfind(_ARROW)
    if idx >= 0:
        s = s[idx + len(_ARROW) :].strip()
    for _ in range(4):
        changed = False
        for pat in _PREFIX_PATTERNS:
            ns = pat.sub("", s)
            if ns != s:
                s = ns
                changed = True
        if not changed:
            break
    return s.strip()


def normalize_dual_speaker(text: str) -> str:
    if "||" not in text:
        return text
    parts = [p.strip() for p in text.split("||")]
    return text if all(parts) else " || ".join(p for p in parts if p)


def parse_id_pipe_response(raw: str | None, n_expected: int) -> dict[int, str]:
    s = (raw or "").strip()
    if s.startswith("```"):
        nl = s.find("\n")
        s = s[nl + 1 :] if nl >= 0 else s
    if s.endswith("```"):
        s = s[: s.rfind("```")]

    result: dict[int, str] = {}
    for line in s.strip().split("\n"):
        line = line.strip()
        if not line or line.startswith("[MEMORY]"):
            continue
        pipe = line.find("|")
        if pipe == -1:
            continue
        id_str = line[:pipe].strip()
        text = line[pipe + 1 :].strip()
        m = re.match(r"^[+-]?\d+", id_str)
        if not m:
            continue
        idx = int(m.group(0), 10) - 1
        if text.startswith("[MEMORY]"):
            continue
        text = re.sub(r"\[MEMORY\].*", "", text, flags=re.S).strip()
        text = re.sub(r"\|\d+\s*$", "", text).strip()
        text = _TAG_RE.sub("", text).strip()
        text = re.sub(r"(?<!\|)\|\s*$", "", text).strip()
        text = re.sub(r"^[| ]+", "", text)
        text = re.sub(r"^[#／> ]+", "", text)
        text = _strip_condense_artifacts(text)
        text = _strip_speaker_tag(text)
        text = normalize_dual_speaker(text)
        if 0 <= idx < n_expected and text:
            result[idx] = text
    return result


def merge_translated(result_map: dict[int, str], texts: list[str]) -> list[str]:
    out: list[str] = []
    for i, orig in enumerate(texts):
        val = result_map.get(i)
        out.append(orig if val is None else val)
    return out


def vi_syllables(text: str | None) -> int:
    return sum(1 for tok in _SYL_SPLIT_RE.split(str(text or "")) if tok)


def build_condense_prompt(
    target: str,
    _target_name: str,
    items: list[dict[str, Any]],
    opts: dict[str, Any] | None = None,
) -> dict[str, str]:
    n = len(items)
    deep = bool((opts or {}).get("deep") is True)
    if target == "vi":
        if deep:
            system = (
                "Bạn là biên tập LỜI ĐỌC lồng tiếng. Các dòng dưới đây ĐÃ rút gọn một lần mà vẫn quá dài so với khung hình, nên cần NÉN SÂU: "
                "viết lại BẢN ĐỌC từ BẢN ĐỦ, độ dài NẰM TRONG khoảng âm tiết cho phép của dòng đó (1 từ tiếng Việt = 1 âm tiết) — khoảng 50–70% BẢN ĐỦ, "
                "KHÔNG được ngắn hơn mức tối thiểu. BẮT BUỘC GIỮ: ý cốt lõi (ai làm gì), con số, tên riêng, phủ định và cách xưng hô. "
                "Được phép: bỏ mệnh đề phụ/chi tiết bổ trợ, bỏ ví von nếu buộc phải chọn, gộp ý bằng cách nói ngắn tự nhiên. "
                "KHÔNG thêm ý mới, KHÔNG đổi nghĩa, KHÔNG viết cụt lủn kiểu điện tín — vẫn là câu nói trọn vẹn, đủ dấu câu.\n"
                f"Trả về ĐÚNG {n} dòng, mỗi dòng 'ID|bản đọc'. KHÔNG markdown, KHÔNG giải thích."
            )
        else:
            system = (
                "Bạn là biên tập LỜI ĐỌC lồng tiếng. Với mỗi dòng bên dưới, viết BẢN ĐỌC gọn hơn từ BẢN ĐỦ, "
                "độ dài NẰM TRONG khoảng âm tiết cho phép của dòng đó (1 từ tiếng Việt = 1 âm tiết) — tức khoảng 70–85% BẢN ĐỦ, "
                "KHÔNG được ngắn hơn mức tối thiểu. GIỮ NGUYÊN: ý chính, hành động, sắc thái/so sánh, con số, tên riêng, phủ định và cách xưng hô. "
                "Được phép: bỏ từ đưa đẩy/đệm, rút gọn cấu trúc, thay cụm dài bằng cách nói ngắn tự nhiên. "
                "KHÔNG thêm ý mới, KHÔNG đổi nghĩa, KHÔNG viết cụt lủn kiểu điện tín. Văn nói tự nhiên, đủ dấu câu.\n"
                f"Trả về ĐÚNG {n} dòng, mỗi dòng 'ID|bản đọc'. KHÔNG markdown, KHÔNG giải thích."
            )
    else:
        if deep:
            system = (
                "You edit dubbing READ lines. The lines below were already condensed once and STILL overflow their screen time, so compress hard: "
                "rewrite the FULL version WITHIN the given syllable/word range (about 50-70% of the FULL line — never below the minimum). "
                "MUST KEEP: the core statement (who does what), numbers, names, negation and forms of address. "
                "Allowed: drop subordinate clauses and secondary detail, drop a simile if forced to choose, merge ideas into shorter natural phrasing. "
                "Do NOT add or change meaning, do NOT produce telegram-style stubs — keep complete spoken sentences with punctuation.\n"
                f"Return EXACTLY {n} lines, each 'ID|condensed text'. No markdown, no explanation."
            )
        else:
            system = (
                "You edit dubbing READ lines. For each line below, rewrite the FULL version into a slightly shorter spoken take "
                "WITHIN the given syllable/word range (about 70-85% of the FULL line — never below the minimum). "
                "KEEP: core meaning, action, nuance/comparisons, numbers, names, negation and forms of address. "
                "Allowed: drop filler, tighten structure, use shorter natural phrasing. "
                "Do NOT add or change meaning, do NOT produce telegram-style stubs. Natural spoken register, full punctuation.\n"
                f"Return EXACTLY {n} lines, each 'ID|condensed text'. No markdown, no explanation."
            )

    lines: list[str] = []
    for item in items:
        bmin = item.get("budgetMin")
        bud = item["budget"]
        range_str = f"{bmin}–{bud}" if (bmin and bmin < bud) else f"≤{bud}"
        if target == "vi":
            lines.append(f"{item['n']}|[{range_str} âm tiết] GỐC: {item['source']} ⟶ BẢN ĐỦ: {item['full']}")
        else:
            lines.append(f"{item['n']}|[{range_str} words] SOURCE: {item['source']} ⟶ FULL: {item['full']}")
    return {"system": system, "user": "\n".join(lines)}


def build_polish_prompt(
    target: str,
    target_name: str,
    items: list[dict[str, Any]],
) -> dict[str, str]:
    n = len(items)
    if target == "vi":
        system = (
            "Bạn là biên tập viên bản địa hoá phim người Việt. Mỗi dòng dưới đây là một câu thoại ĐÃ DỊCH (NHÁP) kèm câu gốc. "
            "Viết lại NHÁP cho trôi chảy, tự nhiên như người Việt nói chuyện thật: thêm trợ từ ngữ khí (nhé, đấy, mà, chứ, cơ, thôi, à, đi…), "
            "từ nối, nói cho tròn câu nếu nháp cụt lủn; sửa trật tự từ còn hơi hướm tiếng nước ngoài. "
            "GIỮ NGUYÊN: nghĩa, hành động, con số, tên riêng, phủ định, CÁCH XƯNG HÔ (đại từ ai-với-ai, không đổi tôi/anh/em/cô/chú…) và mức trang trọng. "
            "KHÔNG thêm ý mới, KHÔNG lược ý, KHÔNG kéo câu dài lê thê. Nháp đã tự nhiên rồi thì trả lại y nguyên.\n"
            f"Trả về ĐÚNG {n} dòng, mỗi dòng 'ID|câu đã biên tập'. KHÔNG markdown, KHÔNG giải thích."
        )
    else:
        system = (
            f"You are a native {target_name} localization editor. Each line below is a DRAFT translation next to its source. "
            f"Rewrite the draft so it flows like real spoken {target_name}: natural discourse particles/connectives, round out clipped lines, "
            "fix source-shaped word order. KEEP UNCHANGED: meaning, actions, numbers, names, negation, the forms of address "
            "(who calls whom what) and the register. Do NOT add new ideas, drop content, or pad lines. If a draft already sounds natural, return it verbatim.\n"
            f"Return EXACTLY {n} lines, each 'ID|edited text'. No markdown, no explanation."
        )
    user = "\n".join(
        f"{it['n']}|GỐC: {it['source']} ⟶ NHÁP: {it['draft']}"
        if target == "vi"
        else f"{it['n']}|SOURCE: {it['source']} ⟶ DRAFT: {it['draft']}"
        for it in items
    )
    return {"system": system, "user": user}


__all__ = [
    "build_condense_prompt",
    "build_glossary_block",
    "build_polish_prompt",
    "build_system_prompt",
    "build_user_text",
    "build_user_text_with_context",
    "cjk_ratio",
    "extract_memory",
    "get_multilang_name_rule",
    "merge_translated",
    "normalize_dual_speaker",
    "parse_id_pipe_response",
    "src_lang_examples",
    "vi_syllables",
    "vi_syllables_spoken",
]
