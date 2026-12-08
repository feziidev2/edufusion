# Student ID card HTML design format

In ID Cards, choose **Custom**, then **Upload HTML design**. You can upload the app's editable HTML template or an HTML/CSS card design containing one `.id-card` for the front and optionally a second `.id-card` for the back. The design appears in the preview. Adjust live fields, give it a name, then press **Save design** before PDF or print.

The app has two import paths:

- **App template:** Download HTML template and edit its colors, field positions, and embedded PNG/JPG artwork. This format preserves editable fields exactly and can be exported again.
- **HTML/CSS artwork:** An ordinary design with `.id-card { width: ...px; height: ...px }` is rendered into PNG artwork in a sandboxed frame, then placed behind the app's live student name, admission number, class, photo, and QR code. One or two `.id-card` elements are supported. Portrait cards use a 54 × 85.6 mm print layout; landscape cards use 85.6 × 54 mm. Edit the live field positions in the designer after import.

Uploaded HTML never runs scripts. Event handlers, external images, stylesheets, and other remote resources are removed. This keeps printing independent of an internet connection and prevents an uploaded design from executing code inside the school app. An external sample photo is replaced by the student's actual photo in the live field. Inline SVG shapes and ordinary CSS artwork can be rendered into the imported PNG. Review static text on the back, such as phone numbers and addresses, before printing.

The downloaded app template includes a fixed preview stylesheet, so opening it in a browser shows the layout. Edit the card's inline colors and field positions; leave that preview stylesheet unchanged. The shorter example below is also importable.

```html
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Student card design</title></head>
<body>
  <div data-student-card-design="1" data-name="My School Card" data-campus="Main Campus" style="width:856px;height:540px;background-color:#f8fbfc;color:#12253b;--card-accent:#078f87">
    <span data-card-field="school" style="left:54px;top:76px;font-size:44px;display:block">school</span>
    <span data-card-field="name" style="left:300px;top:178px;font-size:48px;display:block">name</span>
    <span data-card-field="admission" style="left:300px;top:246px;font-size:28px;display:block">admission</span>
    <span data-card-field="className" style="left:300px;top:296px;font-size:28px;display:block">className</span>
    <span data-card-field="campus" style="left:300px;top:346px;font-size:28px;display:block">campus</span>
    <span data-card-field="session" style="left:300px;top:396px;font-size:28px;display:block">session</span>
    <span data-card-field="expiry" style="left:54px;top:495px;font-size:24px;display:block">expiry</span>
    <span data-card-field="photo" style="left:54px;top:168px;font-size:196px;display:block">photo</span>
    <span data-card-field="qr" style="left:690px;top:344px;font-size:112px;display:block">qr</span>
  </div>
</body>
</html>
```

All nine fields must appear exactly once. Their text is a placeholder; the app supplies the actual values. `left` and `top` are coordinates on the 856 × 540 canvas. `top` is a text baseline, but the photo and QR use it as their top edge. `font-size` controls field size, and `display:none` hides a field. Colors must be six-digit HEX values. A background image can be added as one child of the card `<div>`:

```html
<img data-card-background src="data:image/png;base64,PNG_BASE64_HERE" alt="Card background">
```

The background must be PNG/JPG and at most 21 MiB. The HTML file can be up to 29 MiB to allow base64 overhead. You can also upload PNG/JPG artwork for the front or back separately in the designer. A Pinterest image is a picture, so it becomes a background; converting its pixels to HTML does not create editable student fields automatically.

**Export current HTML** downloads a portable copy with its background. Import makes a new draft and leaves saved designs intact. A campus in the file is used when active; otherwise the current campus is selected. Only Admin / Principal roles can edit and save designs.
