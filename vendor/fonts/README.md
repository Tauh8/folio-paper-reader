# PDF label font

Noto Sans SC is distributed under the [SIL Open Font License](OFL-NotoSansSC.txt). Folio embeds the glyphs used by an annotation so labels survive transfer to a reader without installed Chinese fonts. The static font is used only on the server.

The source is [NotoSansSC variable TrueType from Google Fonts](https://github.com/google/fonts/tree/main/ofl/notosanssc). The source SHA-256 is a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da. The regular instance was generated with fontTools:

~~~sh
fonttools varLib.instancer 'NotoSansSC[wght].ttf' wght=400 --update-name-table -o NotoSansSC-Regular.ttf
~~~

Bundled font SHA-256: f4f22f29af82f159e2e6a2453c871782412460f3b580607a8fdc7f03c5a4e10f.
