.text
.arch armv8.4-a+fp16+dotprod
fadd h0,h0,h0
fjcvtzs w9,d0
sdot v0.4s,v1.16b,v2.16b
svc #0x80
ldraa x0,[x1]
pacia x3,x4
xpaci x0
retab
ldapr x0,[x1]
stlur x0,[x1]
