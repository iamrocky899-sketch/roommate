from PIL import Image, ImageDraw, ImageFont

REG = "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
BOLD = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"

TEAL = (15, 118, 110)
TEAL_D = (17, 94, 89)
BG = (246, 247, 249)
CARD = (255, 255, 255)
TEXT = (20, 32, 30)
MUTED = (107, 122, 119)
BORDER = (227, 232, 230)
WHITE = (255, 255, 255)
LIGHT_TEAL_BG = (224, 242, 241)

PW, PH = 860, 1720  # phone size
GAP = 70
LABEL_H = 90

def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size)

def rr(d, box, radius, fill=None, outline=None, width=1):
    d.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)

def text(d, xy, s, size=34, bold=False, color=TEXT, anchor="la"):
    d.text(xy, s, font=font(size, bold), fill=color, anchor=anchor)

def phone_base(title):
    img = Image.new("RGB", (PW, PH), BG)
    d = ImageDraw.Draw(img)
    # status bar
    text(d, (40, 28), "10:38 pm", 30, True)
    text(d, (PW - 40, 28), "5G   70%", 28, False, MUTED, "ra")
    return img, d

def tabbar(d, active):
    y = PH - 150
    d.rectangle([0, y, PW, PH], fill=WHITE)
    d.line([0, y, PW, y], fill=BORDER, width=2)
    text(d, (150, y + 55), "Home", 36, active == "home",
         TEAL if active == "home" else MUTED, "ma")
    # FAB
    cx, cy, r = PW // 2, y + 45, 62
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=TEAL)
    text(d, (cx, cy), "+", 72, False, WHITE, "mm")
    text(d, (PW - 150, y + 55), "Settle", 36, active == "settle",
         TEAL if active == "settle" else MUTED, "ma")

def card(d, y, h):
    rr(d, [36, y, PW - 36, y + h], 36, CARD, BORDER, 2)
    return y + h

def row(d, y, left, right, left_bold=False, right_bold=True, sub=None):
    text(d, (72, y), left, 36, left_bold)
    if sub:
        text(d, (72, y + 48), sub, 29, False, MUTED)
    text(d, (PW - 72, y), right, 36, right_bold, TEXT, "ra")
    return y + (105 if sub else 78)

def home_screen():
    img, d = phone_base("Home")
    text(d, (40, 105), "Hamara Room", 54, True)
    text(d, (40, 175), "Flat / Roommates · Invite code ", 31, False, MUTED)
    text(d, (512, 175), "K7PX2A", 31, True, TEAL_D)
    rr(d, [PW - 215, 100, PW - 40, 185], 26, None, BORDER, 2)
    text(d, (PW - 128, 122), "Invite", 34, False, TEAL_D, "ma")

    # balance card
    y = 235
    rr(d, [36, y, PW - 36, y + 330], 44, TEAL)
    text(d, (80, y + 45), "Tumhe milna hai", 36, False, LIGHT_TEAL_BG)
    text(d, (80, y + 105), "₹500", 110, True, WHITE)
    text(d, (80, y + 250), "3 members · 2 kharche", 32, False, LIGHT_TEAL_BG)

    y = 615
    card(d, y, 430)
    text(d, (72, y + 38), "Kaun kisko dega", 40, True)
    yy = row(d, y + 125, "Amit -> Rocky", "₹100")
    d.line([72, yy - 18, PW - 72, yy - 18], fill=BORDER, width=2)
    yy = row(d, yy + 8, "Sana -> Rocky", "₹400")
    rr(d, [72, y + 315, PW - 72, y + 400], 26, TEAL)
    text(d, (PW // 2, y + 337), "Settle Karo", 38, True, WHITE, "ma")

    y = 1095
    card(d, y, 360)
    text(d, (72, y + 38), "Recent kharche", 40, True)
    yy = row(d, y + 125, "Dinner", "₹900", sub="Khana · Rocky ne diya")
    d.line([72, yy - 18, PW - 72, yy - 18], fill=BORDER, width=2)
    row(d, yy + 8, "Cab", "₹300", sub="Travel · Amit ne diya")

    tabbar(d, "home")
    return img

def chip(d, x, y, label, active=False):
    w = int(d.textlength(label, font=font(33))) + 56
    rr(d, [x, y, x + w, y + 76], 38, TEAL if active else WHITE,
       TEAL if active else BORDER, 2)
    text(d, (x + w // 2, y + 17), label, 33, False, WHITE if active else TEXT, "ma")
    return x + w + 18

def add_screen():
    img, d = phone_base("Add")
    text(d, (40, 105), "Hamara Room", 54, True)
    text(d, (40, 175), "Flat / Roommates · Invite code K7PX2A", 31, False, MUTED)

    y = 250
    card(d, y, 1230)
    text(d, (72, y + 42), "Kharcha add karo", 44, True)
    text(d, (72, y + 150), "₹", 92, True)
    text(d, (150, y + 140), "900", 104, True)
    d.line([72, y + 300, PW - 72, y + 300], fill=BORDER, width=2)

    text(d, (72, y + 345), "Kis cheez ka kharcha?", 32, False, MUTED)
    rr(d, [72, y + 400, PW - 72, y + 505], 26, WHITE, BORDER, 2)
    text(d, (104, y + 430), "Dinner", 38)

    x = 72
    x = chip(d, x, y + 555, "Khana", True)
    x = chip(d, x, y + 555, "Grocery")
    x = chip(d, x, y + 555, "Rent")
    x = 72
    x = chip(d, x, y + 655, "Bijli")
    x = chip(d, x, y + 655, "Travel")
    x = chip(d, x, y + 655, "Other")

    text(d, (72, y + 785), "Kisne diya?", 32, False, MUTED)
    rr(d, [72, y + 840, PW - 72, y + 945], 26, WHITE, BORDER, 2)
    text(d, (104, y + 870), "Rocky", 38)
    text(d, (PW - 104, y + 870), "v", 38, False, MUTED, "ra")

    text(d, (72, y + 1000), "Kaun-kaun share karega? (equal split)", 32, False, MUTED)
    x = 72
    for name in ["Rocky", "Amit", "Sana"]:
        x = chip(d, x, y + 1060, name, True)

    tabbar(d, "add")
    # save button above tabbar
    rr(d, [36, PH - 300, PW - 36, PH - 190], 30, TEAL)
    text(d, (PW // 2, PH - 272), "Save Karo  ·  har ek ₹300", 40, True, WHITE, "ma")
    return img

def settle_screen():
    img, d = phone_base("Settle")
    text(d, (40, 105), "Hamara Room", 54, True)
    text(d, (40, 175), "Flat / Roommates · Invite code K7PX2A", 31, False, MUTED)

    y = 250
    card(d, y, 760)
    text(d, (72, y + 42), "Settle up", 44, True)

    yy = y + 140
    text(d, (72, yy), "Sana -> Rocky", 40, True)
    text(d, (PW - 72, yy), "₹400", 40, True, TEXT, "ra")
    rr(d, [72, yy + 80, PW - 72, yy + 180], 26, WHITE, BORDER, 2)
    text(d, (104, yy + 110), "rocky@okaxis", 36, False, MUTED)
    rr(d, [72, yy + 215, 500, yy + 325], 26, TEAL)
    text(d, (286, yy + 247), "UPI se ₹400 bhejo", 35, True, WHITE, "ma")
    rr(d, [525, yy + 215, PW - 72, yy + 325], 26, None, BORDER, 2)
    text(d, (656, yy + 247), "Paid mark", 35, False, TEAL_D, "ma")

    d.line([72, yy + 385, PW - 72, yy + 385], fill=BORDER, width=2)
    yy2 = yy + 430
    text(d, (72, yy2), "Amit -> Rocky", 40, True)
    text(d, (PW - 72, yy2), "₹100", 40, True, TEXT, "ra")
    rr(d, [72, yy2 + 80, 500, yy2 + 190], 26, TEAL)
    text(d, (286, yy2 + 112), "UPI se ₹100 bhejo", 35, True, WHITE, "ma")
    rr(d, [525, yy2 + 80, PW - 72, yy2 + 190], 26, None, BORDER, 2)
    text(d, (656, yy2 + 112), "Paid mark", 35, False, TEAL_D, "ma")

    y = 1060
    card(d, y, 300)
    text(d, (72, y + 38), "Settle history", 40, True)
    yy = row(d, y + 125, "Sana -> Rocky", "₹200")
    text(d, (PW - 72, yy + 2), "Undo", 31, False, TEAL_D, "ra")
    text(d, (72, yy + 2), "Partial payment", 31, False, MUTED)

    tabbar(d, "settle")
    return img

screens = [("1 · Home", home_screen()),
           ("2 · Kharcha Add Karo", add_screen()),
           ("3 · Settle / UPI", settle_screen())]

W = PW * 3 + GAP * 4
H = PH + LABEL_H + GAP
canvas = Image.new("RGB", (W, H), (18, 28, 26))
d = ImageDraw.Draw(canvas)
for i, (label, img) in enumerate(screens):
    x = GAP + i * (PW + GAP)
    # rounded phone frame
    frame = Image.new("RGBA", (PW, PH), (0, 0, 0, 0))
    fd = ImageDraw.Draw(frame)
    fd.rounded_rectangle([0, 0, PW, PH], radius=56, fill=(255, 255, 255, 255))
    canvas.paste(img, (x, LABEL_H), frame)
    d.text((x + PW // 2, 28), label, font=font(42, True), fill=WHITE, anchor="ma")

canvas.save("/home/hatch/workspace/your_files/RoomMate_Interface_Screenshot.png")
print("saved", canvas.size)
